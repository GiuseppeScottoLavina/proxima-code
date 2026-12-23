"""Build the panel's native agent using the local Metal build, without editing ds4.

Usage: build_interrupt.py /path/to/ds4 [--patch OUT.patch | --check | --test]
With --patch, write the changes as a unified diff and skip the build.
With --test, link the local objects and run protocol tests without a model.
With --check, apply the patch and compile the patched source without
linking. CI uses this against the latest upstream revision; it needs no
prebuilt engine objects."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import sys
import shlex
import difflib

root = Path(sys.argv[1]).resolve()
target = Path(__file__).resolve().parents[1] / 'native' / 'proxima-agent'
target.parent.mkdir(exist_ok=True)
source = original = (root/'ds4_agent.c').read_text()
def replace(old, new):
    global source
    if source.count(old) != 1:
        raise RuntimeError('Native source changed; review the interrupt patch')
    source = source.replace(old, new)

replace('    if (!w || w->cfg->non_interactive) {',
        """    if (!w || (w->cfg->non_interactive &&
        (w->cfg->gen.prompt || !getenv("PROXIMA_WEB_APPROVAL") ||
         strcmp(getenv("PROXIMA_WEB_APPROVAL"), "1") != 0))) {""")
replace('static int agent_read_stdin_available(agent_input_buf *in, bool *eof) {',
        """static void agent_panel_approval_marker(const char *kind, const char *message) {
    static const char hex[] = "0123456789abcdef";
    char encoded[2 * 255 + 1];
    size_t len = strnlen(message, 255);
    for (size_t i = 0; i < len; i++) {
        unsigned char byte = (unsigned char)message[i];
        encoded[2 * i] = hex[byte >> 4];
        encoded[2 * i + 1] = hex[byte & 15];
    }
    encoded[2 * len] = 0;
    char marker[sizeof(encoded) + 80];
    int size = snprintf(marker, sizeof(marker), "+PROXIMA_APPROVAL %s %s\\n", kind, encoded);
    if (size > 0 && (size_t)size < sizeof(marker))
        write_all(STDERR_FILENO, marker, (size_t)size);
}

static int agent_read_stdin_available(agent_input_buf *in, bool *eof) {""")
replace('    const bool one_shot = cfg->gen.prompt != NULL;',
        '    agent_noninteractive_marker("+PROXIMA_CANCEL_SUPPORTED");\n    const bool one_shot = cfg->gen.prompt != NULL;')
replace('            if (input.len != old_len) {', '''
            if (input.len > old_len && memchr(input.ptr + old_len, 3, input.len - old_len)) {
                agent_input_buf_free(&input);
                agent_prompt_queue_free(&queue);
                if (!worker_is_idle(&worker)) worker_interrupt(&worker);
                if (approval_pending) {
                    worker_answer_web_approval(&worker, false, "interrupted");
                    approval_pending = false;
                }
                agent_noninteractive_marker("+PROXIMA_CANCEL_ACK");
                waiting_announced = false;
            } else {
                size_t write_pos = old_len;
                for (size_t i = old_len; i < input.len; i++) {
                    unsigned char byte = (unsigned char)input.ptr[i];
                    if (byte == 0x1e || byte == 0x1f) {
                        if (approval_pending) {
                            worker_answer_web_approval(&worker, byte == 0x1f, NULL);
                            approval_pending = false;
                        }
                    } else if (byte == 0x1d && panel_sessions) {
                        panel_submit_now = true;
                    } else {
                        input.ptr[write_pos++] = input.ptr[i];
                    }
                }
                input.len = write_pos;
                if (input.ptr) input.ptr[input.len] = 0;
            }
            if (input.len != old_len) {''')
# 0x1d ends a prompt at once: the panel writes each prompt in one call, so the
# 200 ms quiet period only adds latency.
replace('''                quiet_deadline = now_sec() + 0.200;
                waiting_announced = false;
            }
''', '''                quiet_deadline = now_sec() + 0.200;
                waiting_announced = false;
            }
            if (panel_submit_now && input.len > 0) quiet_deadline = now_sec();
            panel_submit_now = false;
''')
replace('    if (!strcmp(call->name, "read")) return agent_tool_read(w, call);',
        """    const char *panel_mode = getenv("PROXIMA_MODE");
    if (panel_mode && (strcmp(panel_mode, "read") == 0 || strcmp(panel_mode, "plan") == 0) &&
        strcmp(call->name, "read") && strcmp(call->name, "more") &&
        strcmp(call->name, "list") && strcmp(call->name, "search"))
        return xstrdup("Tool unavailable in this panel mode. Only read-only local inspection is allowed.\\n");

    if (!strcmp(call->name, "read")) return agent_tool_read(w, call);""")
# Native session checkpoints are opt-in for panel clients.
replace('static int run_agent_non_interactive(ds4_engine *engine, agent_config *cfg) {',
        """static void agent_panel_save(agent_worker *worker) {
    char sha[41], err[512] = {0}, marker[80];
    const double started = now_sec();
    if (agent_worker_save_session_now(worker, sha, NULL, err, sizeof(err))) {
        fprintf(stderr, "ds4-agent: native snapshot saved in %.0f ms\\n", (now_sec() - started) * 1000.0);
        snprintf(marker, sizeof(marker), "+PROXIMA_SAVED %s", sha);
        agent_noninteractive_marker(marker);
    } else {
        fprintf(stderr, "ds4-agent: session save failed: %s\\n", err);
        agent_noninteractive_marker("+PROXIMA_SAVE_FAILED");
    }
}

static int run_agent_non_interactive(ds4_engine *engine, agent_config *cfg) {""")
replace('    bool one_shot_submitted = false;',
        """    const bool panel_sessions = !one_shot && getenv("PROXIMA_SESSIONS") != NULL;
    const char *panel_cadence_value = getenv("PROXIMA_SNAPSHOT_CADENCE");
    const int panel_cadence = panel_cadence_value ? atoi(panel_cadence_value) : 1;
    unsigned int panel_turns_since_save = 0;
    bool panel_restore_pending = panel_sessions;
    bool approval_pending = false;
    bool panel_submit_now = false;
    const char *approval_protocol = getenv("PROXIMA_APPROVALS");
    const bool structured_approvals = approval_protocol && !strcmp(approval_protocol, "1");
    if (panel_sessions) {
        agent_noninteractive_marker("+PROXIMA_QUEUE_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_MODE_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_EVENTS_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_SUBMIT_SUPPORTED");
    }
    bool one_shot_submitted = false;""")
replace('        if (one_shot && !one_shot_submitted && initialized) {',
        """        if (panel_restore_pending && initialized && idle) {
            panel_restore_pending = false;
            const char *sha = getenv("PROXIMA_RESTORE_SHA");
            if (sha && sha[0]) {
                char err[512] = {0};
                if (agent_worker_switch_session(&worker, sha, 0, err, sizeof(err))) {
                    agent_noninteractive_marker("+PROXIMA_RESTORED");
                } else {
                    fprintf(stderr, "ds4-agent: session restore failed: %s\\n", err);
                    agent_noninteractive_marker("+PROXIMA_RESTORE_FAILED");
                }
            }
        }

        if (one_shot && !one_shot_submitted && initialized) {""")
replace('            agent_noninteractive_marker("+DWARFSTAR_WAITING");',
        """            agent_noninteractive_marker("+DWARFSTAR_WAITING");
            /* Announce readiness first: the snapshot is written while the user
             * types, and a prompt sent meanwhile waits in the pipe. */
            agent_status status = {0};
            worker_get_status(&worker, &status);
            if (panel_sessions && panel_cadence > 0 && status.state == AGENT_WORKER_IDLE &&
                agent_worker_needs_save(&worker) && ++panel_turns_since_save >= (unsigned)panel_cadence)
            {
                panel_turns_since_save = 0;
                agent_noninteractive_marker("+PROXIMA_SAVING");
                agent_panel_save(&worker);
            }""")
replace('        if (worker_take_queued_user_drain_request(&worker)) {\n            char *queued = agent_prompt_queue_take_all(&queue);',
        """        char web_message[256];
        if (worker_take_web_approval_request(&worker, web_message, sizeof(web_message))) {
            if (worker_should_interrupt(&worker)) {
                worker_answer_web_approval(&worker, false, "interrupted");
            } else {
                approval_pending = true;
                if (!stdin_eof) {
                    if (structured_approvals) agent_panel_approval_marker("browser.start", web_message);
                    else agent_noninteractive_marker("+PROXIMA_WEB_APPROVAL");
                }
            }
        }
        if (stdin_eof && approval_pending) {
            worker_answer_web_approval(&worker, false, "editor input closed");
            approval_pending = false;
        }

        if (worker_take_queued_user_drain_request(&worker)) {
            char *queued = agent_prompt_queue_take_all(&queue);""")
replace('                if (!worker_submit(&worker, prompt)) {',
        """                if (worker_submit(&worker, prompt)) {
                    if (panel_sessions) agent_noninteractive_marker("+DWARFSTAR_QUEUED");
                } else {""")
replace('            queue.len == 0 && worker_is_idle(&worker))\n            break;',
        """            queue.len == 0 && worker_is_idle(&worker)) {
            if (panel_sessions && panel_cadence >= 0 && agent_worker_needs_save(&worker))
                agent_panel_save(&worker);
            break;
        }""")
# Custom launchers may include --mtp before the panel's arguments.
replace('        } else if (!strcmp(arg, "--mtp")) {',
        '        } else if (!strcmp(arg, "--no-mtp")) {\n'
        '            c.engine.glm_mtp = false;\n'
        '            c.engine.glm_mtp_timing = false;\n'
        '        } else if (!strcmp(arg, "--mtp")) {')
# A custom DeepSeek launcher can set the streaming flag before the panel.
replace('        } else if (!strcmp(arg, "--ssd-streaming")) {',
        '        } else if (!strcmp(arg, "--no-ssd-streaming")) {\n'
        '            c.engine.ssd_streaming = false;\n'
        '        } else if (!strcmp(arg, "--ssd-streaming")) {')
# Live activity events for the panel, written inline on stdout so they stay
# ordered with the text: ESC ] 7770 ; <event> BEL. Enabled by PROXIMA_SESSIONS.
replace('static void renderer_reset_color(agent_token_renderer *r) {',
        """static void agent_panel_event(agent_worker *w, const char *event) {
    static int enabled = -1;
    if (enabled < 0) enabled = getenv("PROXIMA_SESSIONS") != NULL;
    if (!enabled || !w) return;
    char marker[96];
    int size = snprintf(marker, sizeof(marker), "\\x1b]7770;%s\\x07", event);
    if (size > 0 && (size_t)size < sizeof(marker)) agent_publish(w, marker, (size_t)size);
}

/* Reasoning opens on its first visible character, so a round that goes
 * straight to an answer or a tool call leaves no empty reasoning block. */
static agent_worker *panel_think_worker;
static void agent_panel_think_open(agent_worker *w) { panel_think_worker = w; }
static void agent_panel_think_close(agent_worker *w) {
    if (panel_think_worker) { panel_think_worker = NULL; return; }
    agent_panel_event(w, "/think");
}
static void agent_panel_think_char(char c) {
    if (!panel_think_worker || isspace((unsigned char)c)) return;
    agent_worker *w = panel_think_worker;
    panel_think_worker = NULL;
    agent_panel_event(w, "think");
}

/* "done N" plus a measure of the result the model received: its size, an
 * error flag, the lines a read returned, the entries a list found or the
 * matches a search found. */
static void agent_panel_result(char *event, size_t size, int index, const char *name, const char *res) {
    const char *text = res ? res : "";
    int used = snprintf(event, size, "done %d b=%zu", index, strlen(text));
    if (used < 0 || (size_t)used >= size) return;
    char *end = event + used;
    size_t left = size - (size_t)used;
    int exit_code;
    const char *line = strchr(text, '\\n');
    if (!strncmp(text, "bash job=", 9) && line &&
        sscanf(line + 1, "exit_status=%d", &exit_code) == 1 && exit_code != 0) {
        snprintf(end, left, " err why=exit %d", exit_code);
        return;
    }
    if (!strncmp(text, "Tool error", 10) || !strncmp(text, "Tool unavailable", 16)) {
        /* The reason, so the panel can say why: the text after "failed: ",
         * else after "Tool error:", first line, at most 48 bytes. */
        const char *why = strstr(text, "failed: ");
        why = why ? why + 8 : !strncmp(text, "Tool error", 10) ? text + 10 : text;
        while (*why == ':' || *why == ' ') why++;
        size_t len = strcspn(why, "\\n");
        if (len > 48) {
            len = 48;
            while (len > 0 && ((unsigned char)why[len] & 0xC0) == 0x80) len--;
        }
        char reason[49];
        for (size_t k = 0; k < len; k++) {
            unsigned char byte = (unsigned char)why[k];
            reason[k] = byte < 0x20 || byte == 0x7f ? '?' : (char)byte;
        }
        reason[len] = 0;
        if (len) snprintf(end, left, " err why=%s", reason);
        else snprintf(end, left, " err");
        return;
    }
    if (!name) return;
    if (!strcmp(name, "read") || !strcmp(name, "more")) {
        const char *newline = strchr(text, '\\n');
        const char *mark = strstr(text, ": lines ");
        int first = 0, last = 0;
        if (mark && (!newline || mark < newline) && sscanf(mark + 8, "%d-%d", &first, &last) == 2) {
            const char *partial = strstr(mark, "(partial read)");
            int wrote = snprintf(end, left, " read=%d-%d%s", first, last, partial && (!newline || partial < newline) ? " part" : "");
            /* A continued read names no file in its call: add the file's name, taken
             * from the result header, without control bytes or a split character. */
            if (!strcmp(name, "more") && wrote > 0 && (size_t)wrote < left) {
                const char *base = text;
                for (const char *p = text; p < mark; p++) if (*p == '/') base = p + 1;
                size_t len = (size_t)(mark - base);
                if (len > 32) {
                    len = 32;
                    while (len > 0 && ((unsigned char)base[len] & 0xC0) == 0x80) len--;
                }
                char file[33];
                for (size_t k = 0; k < len; k++) {
                    unsigned char byte = (unsigned char)base[k];
                    file[k] = byte < 0x20 || byte == 0x7f ? '?' : (char)byte;
                }
                file[len] = 0;
                if (len) snprintf(end + wrote, left - (size_t)wrote, " file=%s", file);
            }
        }
    } else if (!strcmp(name, "list")) {
        int entries = -1;
        for (const char *p = text; *p; p++) if (*p == '\\n') entries++;
        bool more = strstr(text, "... more entries omitted ...") != NULL;
        if (more) entries--;
        if (entries >= 0) snprintf(end, left, " entries=%d%s", entries, more ? " more" : "");
    } else if (!strcmp(name, "search")) {
        int matches = 0;
        if (sscanf(text, "%d match", &matches) == 1 || !strncmp(text, "No matches", 10))
            snprintf(end, left, " matches=%d", matches);
    }
}

static void renderer_reset_color(agent_token_renderer *r) {""")
replace('            sr->in_think = true;\n            i += strlen(think_open);',
        '            sr->in_think = true;\n            agent_panel_think_open(sr->renderer->worker);\n            i += strlen(think_open);')
replace('            renderer_end_thinking(sr->renderer);\n            sr->post_think_gap',
        '            renderer_end_thinking(sr->renderer);\n            agent_panel_think_close(sr->renderer->worker);\n            sr->post_think_gap')
replace('            .in_think = in_think,\n        };\n        agent_edit_upto_forcer upto_forcer = {0};',
        '            .in_think = in_think,\n        };\n        if (in_think) agent_panel_think_open(w);\n        agent_edit_upto_forcer upto_forcer = {0};')
# The names go in an OSC record. An unknown tool can have a model-supplied
# name, so keep it from changing the record or exceeding the event buffer.
dispatch = 'static char *agent_execute_tool_call(agent_worker *w, const agent_tool_call *call) {'
replace(dispatch, r'''static const char *agent_panel_name(const agent_tool_call *call) {
    const char *name = call->name;
    if (!name || !*name || strlen(name) > 48 || name[strspn(name,
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")])
        return "tool";
    return name;
}

''' + dispatch)
replace('        agent_tool_observation_puts(&obs, hdr);\n',
        """        agent_tool_observation_puts(&obs, hdr);
        char panel_event[96];
        snprintf(panel_event, sizeof(panel_event), "run %d %s", i + 1, agent_panel_name(&calls->v[i]));
        agent_panel_event(w, panel_event);
""")
replace('            agent_tool_view_image(w, &calls->v[i], &obs);\n',
        """            size_t offset = obs.parts[obs.part_count - 1].len;
            agent_tool_view_image(w, &calls->v[i], &obs);
            /* A successful image starts a new text part. Errors append to the old one. */
            const char *result = obs.parts[obs.part_count - 1].text + (obs.image_count > before ? 0 : offset);
            agent_panel_result(panel_event, sizeof(panel_event), i + 1, "view_image", result);
            agent_panel_event(w, panel_event);
""")
replace('        char *res = agent_execute_tool_call(w, &calls->v[i]);\n',
        """        char *res = agent_execute_tool_call(w, &calls->v[i]);
        agent_panel_result(panel_event, sizeof(panel_event), i + 1, calls->v[i].name, res);
        agent_panel_event(w, panel_event);
""")
replace('snprintf(header, sizeof(header), "\\n[tool:%s] unknown tool\\n", call->name);',
        'snprintf(header, sizeof(header), "\\n[tool:%s] unknown tool\\n", agent_panel_name(call));')
replace('    agent_publish(w, shown, strlen(shown));\n    agent_tool_observation_add_image',
        '''    char *safe = agent_terminal_safe_text(shown, strlen(shown));
    agent_publish(w, safe, strlen(safe));
    free(safe);
    agent_tool_observation_add_image''')

# Older DwarfStar versions do not have Mistral. Keep their existing tool
# renderer intact. In Tekken mode validation happens only at end of turn,
# after the streaming visualizer's last chance to see a function name.
if 'AGENT_TOOL_SYNTAX_MISTRAL5' in original:
    observation = 'static agent_tool_observation agent_execute_tool_observation('
    replace(observation, r'''/* Announce the complete, validated batch in execution order. Only display
 * the target or a short command preview. Never print edit/write payloads. */
static void agent_panel_mistral_header(agent_worker *w, const agent_tool_call *call) {
    const char *name = agent_panel_name(call);
    const char *path = agent_tool_arg_value(call, "path");
    const char *arg = path;
    const char *prefix = name;
    if (!strcmp(name, "read") && path) prefix = "Reading";
    else if (!strcmp(name, "bash")) {
        prefix = "$";
        arg = agent_tool_arg_value(call, "command");
    } else if (!strcmp(name, "google_search") || !strcmp(name, "search")) {
        if (!strcmp(name, "google_search")) prefix = "google";
        arg = agent_tool_arg_value(call, "query");
    } else if (!strcmp(name, "visit_page")) {
        prefix = "visit";
        arg = agent_tool_arg_value(call, "url");
    } else if (!strcmp(name, "bash_status") || !strcmp(name, "bash_stop")) {
        arg = agent_tool_arg_value(call, "job");
    }
    if (!arg) arg = "";
    char label[320];
    int n = snprintf(label, sizeof(label), "%s%s%s%s%s", prefix, *arg ? " " : "", arg,
                     path && !strcmp(name, "search") ? " path=" : "",
                     path && !strcmp(name, "search") ? path : "");
    if (n < 0) return;
    size_t len = strcspn(label, "\r\n");
    if (len > 300) {
        len = 300;
        while (len && ((unsigned char)label[len] & 0xc0) == 0x80) len--;
    }
    for (size_t j = 0; j < len; j++)
        if ((unsigned char)label[j] < 32 || label[j] == 127) label[j] = ' ';
    label[len] = 0;
    agent_publishf(w, "🛠️ %s%s\n", label, len < (size_t)n ? "…" : "");
}

''' + observation)
    replace('    agent_tool_observation_init(&obs);\n    for (int i = 0; i < calls->len; i++) {',
            '''    agent_tool_observation_init(&obs);
    if (getenv("PROXIMA_SESSIONS") && ds4_engine_is_mistral5(w->engine))
        for (int i = 0; i < calls->len; i++) agent_panel_mistral_header(w, &calls->v[i]);
    for (int i = 0; i < calls->len; i++) {''')
    # Keep explicit ranges, whole files and "more" intact. A first read on a
    # large context otherwise returns 500 lines per file, often in one batch.
    replace('    int count = agent_parse_int_default(agent_tool_arg_value(call, "max_lines"),\n'
            '                                        agent_read_default_lines(w), 1, INT_MAX);',
            '''    int initial = agent_read_default_lines(w);
    if (getenv("PROXIMA_SESSIONS") && ds4_engine_is_mistral5(w->engine))
        initial = AGENT_READ_DEFAULT_LINES_SMALL;
    int count = agent_parse_int_default(agent_tool_arg_value(call, "max_lines"),
                                        initial, 1, INT_MAX);''')
    replace('    char *prompt_text = agent_compact_make_prompt(reason);',
            r'''    char *prompt_text = agent_compact_make_prompt(reason);
    if (getenv("PROXIMA_SESSIONS") && ds4_engine_is_mistral5(w->engine)) {
        static const char evidence[] =
            "\nFor each verified conclusion, preserve the finding and its file and line range. "
            "Separate finished checks from unresolved questions so completed work can be reused.\n";
        size_t used = strlen(prompt_text);
        prompt_text = xrealloc(prompt_text, used + sizeof(evidence));
        memcpy(prompt_text + used, evidence, sizeof(evidence));
    }''')
replace('    if (r->log_only) return;\n    if (!r->format_markdown || (r->in_think && !r->use_color)) {',
        '    if (r->log_only) return;\n    if (r->in_think) agent_panel_think_char(c);\n    if (!r->format_markdown || (r->in_think && !r->use_color)) {')
# A tool call written inside the reasoning is hidden and not run: say so.
replace('    if (ignored) sr->dsml_in_think = true;\n    sr->dsml_start_len = 0;',
        '    if (ignored) sr->dsml_in_think = true;\n    if (ignored) agent_panel_event(sr->renderer->worker, "think-tool");\n    sr->dsml_start_len = 0;')
replace('static void worker_progress_cb(void *ud, const char *event, int current, int total) {',
        'static void agent_noninteractive_marker(const char *msg);\n\nstatic void worker_progress_cb(void *ud, const char *event, int current, int total) {')
# Live prefill progress for the panel on stderr, at most four times a second:
# +PROXIMA_PREFILL <done> <total> <tokens per second>.
replace("""    w->status.prefill_tps =
        done > 0 && elapsed > 0.0 ? (double)done / elapsed : 0.0;
    agent_wake_locked(w);
    pthread_mutex_unlock(&w->mu);
}""", """    w->status.prefill_tps =
        done > 0 && elapsed > 0.0 ? (double)done / elapsed : 0.0;
    double panel_tps = w->status.prefill_tps;
    agent_wake_locked(w);
    pthread_mutex_unlock(&w->mu);
    static double panel_progress_at;
    double panel_now = now_sec();
    if (getenv("PROXIMA_SESSIONS") && progress_total > 0 &&
        (done == progress_total || panel_now - panel_progress_at >= 0.25)) {
        panel_progress_at = panel_now;
        char marker[80];
        snprintf(marker, sizeof(marker), "+PROXIMA_PREFILL %d %d %.0f", done, progress_total, panel_tps);
        agent_noninteractive_marker(marker);
    }
}""")
# Reset the interrupt at submission, before the I/O thread can request cancellation.
prefix, body = source.split("static int worker_run_turn(agent_worker *w, const char *user_text) {")
source = prefix + "static int worker_run_turn(agent_worker *w, const char *user_text) {" + body.replace("    w->interrupt = false;\n    w->status.error[0]", "    w->status.error[0]", 1)
replace('        w->cmd_text = xstrdup(text);','        w->interrupt = false;\n        w->cmd_text = xstrdup(text);')
# Qwen has a token of its own for <tool_call> and one for </tool_call>. The
# engine writes the system text of Qwen as plain text, so the markers of the
# tool format reach the model in pieces it never saw in that role, and it opens
# calls that the parser refuses. Only those two markers become tokens here: the
# rest of the text stays plain, the -sys text of the user included.
replace("""static void agent_append_system_prompt(ds4_engine *engine, ds4_tokens *tokens,
                                       const char *extra, bool edit_upto) {""", """static void agent_append_qwen_tools(ds4_engine *engine, ds4_tokens *tokens, const char *text) {
    static const char *const markers[] = {"<tool_call>", "</tool_call>"};
    ds4_tokenize_rendered_chat(engine, "<|im_start|>system\\n", tokens);
    const char *span = text;
    for (const char *p = text; ; p++) {
        const char *marker = NULL;
        for (size_t i = 0; *p == '<' && i < 2; i++)
            if (!strncmp(p, markers[i], strlen(markers[i]))) marker = markers[i];
        if (*p && !marker) continue;
        if (p > span) {
            char *plain = xstrndup(span, (size_t)(p - span));
            ds4_tokenize_text(engine, plain, tokens);
            free(plain);
        }
        if (!*p) break;
        ds4_tokenize_rendered_chat(engine, marker, tokens);
        span = p + strlen(marker);
        p = span - 1;
    }
    ds4_tokenize_rendered_chat(engine, "<|im_end|>\\n", tokens);
}

static void agent_append_system_prompt(ds4_engine *engine, ds4_tokens *tokens,
                                       const char *extra, bool edit_upto) {""")
replace("""    if (agent_syntax_is_xml_tool_call(agent_tool_syntax_for_engine(engine)))
        ds4_chat_append_message(engine, tokens, "system", tools_prompt);""", """    if (agent_tool_syntax_for_engine(engine) == AGENT_TOOL_SYNTAX_QWEN)
        agent_append_qwen_tools(engine, tokens, tools_prompt);
    else if (agent_syntax_is_xml_tool_call(agent_tool_syntax_for_engine(engine)))
        ds4_chat_append_message(engine, tokens, "system", tools_prompt);""")
replace("""        ds4_chat_append_message(w->engine, &w->transcript, "system", reminder);""", """        if (agent_tool_syntax_for_engine(w->engine) == AGENT_TOOL_SYNTAX_QWEN)
            agent_append_qwen_tools(w->engine, &w->transcript, reminder);
        else
            ds4_chat_append_message(w->engine, &w->transcript, "system", reminder);""")
# Qwen also quotes the marker while it reasons or explains: that is text, not a
# call, and stopping there cut its reasoning short and ended turns with nothing
# done. In the reasoning, and in the middle of a line of an answer, a call is
# one only when its function line follows; at the start of a line of an answer
# nothing changes, so a malformed call still goes back to the model.
replace("""/* Route ordinary assistant bytes either to normal markdown rendering or into
 * the DSML detector.""", """/* -1: the usual detector decides; 0: text; 1: undecided yet; 2: a call. */
static int agent_qwen_marker_kind(const agent_stream_renderer *sr) {
    static const char *const forms[] = {"<tool_call>\\n<function=", "<tool_call><function="};
    if (sr->syntax != AGENT_TOOL_SYNTAX_QWEN ||
        (!sr->in_think && sr->renderer->last_output_newline)) return -1;
    for (size_t i = 0; i < 2; i++) {
        size_t len = strlen(forms[i]);
        if (sr->dsml_start_len <= len && !memcmp(forms[i], sr->dsml_start_tail, sr->dsml_start_len))
            return sr->dsml_start_len == len ? 2 : 1;
    }
    return 0;
}

/* Route ordinary assistant bytes either to normal markdown rendering or into
 * the DSML detector.""")
replace("""        bool complete = false, implicit_invoke = false;
        if (agent_stream_dsml_start_match(sr->syntax,""", """        bool complete = false, implicit_invoke = false;
        const int qwen_marker = agent_qwen_marker_kind(sr);
        if (qwen_marker == 1) return;
        if (qwen_marker == 2) {
            char held[sizeof(sr->dsml_start_tail)];
            const size_t held_len = sr->dsml_start_len;
            memcpy(held, sr->dsml_start_tail, held_len);
            agent_stream_start_dsml(sr, sr->in_think);
            for (size_t i = strlen(start); i < held_len; i++)
                agent_stream_feed_dsml_byte(sr, held[i]);
            return;
        }
        if (qwen_marker < 0 && agent_stream_dsml_start_match(sr->syntax,""")
# Qwen can end its message while it is still reasoning, which left a turn with no
# call and no answer. Once per round, close the reasoning for it and go on: what
# it does next is a call, an answer, or a stop that is then taken at its word.
replace("""            int token = worker_sample_with_mode(w, cfg, greedy_sampling, &rng);
            if (ds4_token_is_stop_for_think_mode(w->engine, token, think_mode)) {
""", """            int token = worker_sample_with_mode(w, cfg, greedy_sampling, &rng);
            if (ds4_token_is_stop_for_think_mode(w->engine, token, think_mode)) {
                if (agent_qwen_stopped_in_think(&stream, &think_closed, max_tokens - generated)) {
                    if (worker_close_think(w, max_tokens, &generated, t0, &stream,
                                           err, sizeof(err)) == 0) continue;
                    agent_dsml_parser_free(&dsml);
                    agent_set_error(w, err);
                    return 1;
                }
""")
replace("""                                                     think_mode)) {
                    model_stopped = true;
                    ds4_session_rewind(w->session, block_start + ti);
""", """                                                     think_mode)) {
                    if (agent_qwen_stopped_in_think(&stream, &think_closed, max_tokens - generated)) {
                        if (agent_worker_rewind(w, block_start + ti, err, sizeof(err)) != 0 ||
                            worker_close_think(w, max_tokens, &generated, t0, &stream,
                                               err, sizeof(err)) != 0) {
                            agent_dsml_parser_free(&dsml);
                            agent_set_error(w, err);
                            return 1;
                        }
                        restart_sampling = true;
                        break;
                    }
                    model_stopped = true;
                    /* The transcript ends with this same token. Mistral cannot
                     * step back, so a rewind here would reread the whole chat. */
                    if (tool_syntax != AGENT_TOOL_SYNTAX_MISTRAL5 || ti + 1 < ntok ||
                        token != ds4_token_eos(w->engine))
                        ds4_session_rewind(w->session, block_start + ti);
""")
replace("""        agent_edit_upto_forcer upto_forcer = {0};
""", """        agent_edit_upto_forcer upto_forcer = {0};
        bool think_closed = false;
""")
replace("""/* ============================================================================
 * Model Worker Thread
""", """static bool agent_qwen_stopped_in_think(const agent_stream_renderer *sr, bool *closed, int room) {
    if (sr->syntax != AGENT_TOOL_SYNTAX_QWEN || !sr->in_think || sr->dsml_active ||
        *closed || room < 64) return false;
    *closed = true;
    return true;
}

static int worker_close_think(agent_worker *w, int max_tokens, int *generated, double t0,
                              agent_stream_renderer *stream, char *err, size_t err_len) {
    ds4_tokens tokens = {0};
    ds4_tokenize_rendered_chat(w->engine, "\\n</think>\\n\\n", &tokens);
    agent_trace(w, "message ended inside the reasoning: closing it and going on");
    int rc = 0;
    for (int i = 0; !rc && i < tokens.len && *generated < max_tokens; i++)
        rc = worker_accept_generated_token(w, tokens.v[i], generated, t0, stream, err, err_len);
    ds4_tokens_free(&tokens);
    return rc;
}

/* ============================================================================
 * Model Worker Thread
""")
# One file for the checkpoint of the system prompt is rewritten each time the
# model, the session mode or the project instructions change, and the launch
# after that reads the prompt again. Panel sessions keep one file for each; the
# extension removes the old ones.
replace("""/* Start a new session at the system/tool prompt.  A fixed sysprompt.kv
""", """static void agent_panel_sysprompt_path(agent_worker *w, const char *model,
                                       const char *text, size_t len) {
    uint64_t h = 1469598103934665603ULL;
    for (const char *p = model ? model : ""; *p; p++) h = (h ^ (uint8_t)*p) * 1099511628211ULL;
    h *= 1099511628211ULL;
    for (size_t i = 0; i < len; i++) h = (h ^ (uint8_t)text[i]) * 1099511628211ULL;
    char name[48];
    snprintf(name, sizeof(name), "sysprompt.proxima-%016llx.kv", (unsigned long long)h);
    free(w->sysprompt_path);
    w->sysprompt_path = ds4_kvstore_path_join(w->cache_dir, name);
}

/* Start a new session at the system/tool prompt.  A fixed sysprompt.kv
""")
replace("""    bool loaded = false;
    char load_err[160] = {0};
    if (w->sysprompt_path) {
""", """    bool loaded = false;
    char load_err[160] = {0};
    if (w->sysprompt_path && getenv("PROXIMA_SESSIONS"))
        agent_panel_sysprompt_path(w, w->cfg->engine.model_path, text, text_len);
    if (w->sysprompt_path) {
""")
replace("""            agent_trace(w, "sysprompt kv hit file=%s tokens=%d",
""", """            if (getenv("PROXIMA_SESSIONS")) utimes(w->sysprompt_path, NULL); /* Recently used. */
            agent_trace(w, "sysprompt kv hit file=%s tokens=%d",
""")
if '--patch' in sys.argv:
    out = Path(sys.argv[sys.argv.index('--patch') + 1])
    out.write_text(''.join(difflib.unified_diff(original.splitlines(True), source.splitlines(True),
                                                'a/ds4_agent.c', 'b/ds4_agent.c')))
    print(out)
    sys.exit(0)
commands = subprocess.check_output(['make','-nB','ds4-agent'],cwd=root,text=True).splitlines()
with TemporaryDirectory(dir=target.parent) as folder:
    src = Path(folder)/'panel.c'
    obj = Path(folder)/'panel.o'
    src.write_text(source)
    compile_cmd, = [shlex.split(line) for line in commands if line.endswith(' -o ds4_agent.o ds4_agent.c')]
    link_cmd, = [shlex.split(line) for line in commands if ' -o ds4-agent ds4_agent.o ' in line]
    if '--test' in sys.argv:
        src = Path(__file__).resolve().parents[1] / 'test' / 'companion.c'
        compile_cmd[-3:-3] = ['-Wno-unused-function','-I',folder]
    subprocess.run(compile_cmd[:-2]+[str(obj),str(src),'-I',str(root)],cwd=root,check=True)
    if '--check' in sys.argv:
        print('Panel patch applies and compiles against', root)
        sys.exit(0)
    binary = Path(folder) / target.name
    link_cmd[link_cmd.index('ds4-agent')] = str(binary)
    link_cmd[link_cmd.index('ds4_agent.o')] = str(obj)
    subprocess.run(link_cmd,cwd=root,check=True)
    if '--test' in sys.argv:
        subprocess.run([str(binary)], cwd=folder, check=True)
        sys.exit(0)
    binary.replace(target)
