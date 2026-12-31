"""Build the panel's native agent using the local Metal build, without editing ds4.

It patches ds4_agent.c for the panel, and the image encoder of Mistral in ds4.c
and ds4_metal.m. The patched copies are compiled into native/proxima-agent.

Usage: build_interrupt.py /path/to/ds4 [--patch OUT.patch | --check | --test]
With --patch, write the changes as a unified diff and skip the build.
With --test, link the local objects and run protocol tests without a model.
With --check, apply the patch and compile the patched source without
linking. CI uses this against the latest upstream revision; it needs no
prebuilt engine objects."""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import subprocess
import sys
import shlex
import difflib

root = Path(sys.argv[1]).resolve()
target = Path(__file__).resolve().parents[1] / 'native' / 'proxima-agent'
target.parent.mkdir(exist_ok=True)
source = original = (root/'ds4_agent.c').read_text()
here = Path(__file__).resolve().parent
state = '#define AGENT_PANEL_ENCODER "@ENCODER@"\n' + (here/'panel_state.c').read_text()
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
                panel_step_deadline = 0;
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
                    } else if (byte == 0x1c && panel_sessions) {
                        panel_new_chat = true;
                    } else if (byte == 0x1a && panel_sessions) {
                        panel_compact = true;
                    } else {
                        input.ptr[write_pos++] = input.ptr[i];
                    }
                }
                input.len = write_pos;
                if (input.ptr) input.ptr[input.len] = 0;
            }
            if (panel_new_chat) {
                /* Only between turns, with nothing waiting to be sent. */
                panel_new_chat = false;
                const bool ready = initialized && worker_is_idle(&worker) && !queue.len &&
                                   !input.len && !stdin_eof && !approval_pending;
                agent_noninteractive_marker(ready && agent_panel_new_chat(&worker, panel_cadence >= 0) ?
                                            "+PROXIMA_NEW" : "+PROXIMA_NEW_FAILED");
                panel_turns_since_save = 0;
                waiting_announced = false;
            }
            if (panel_compact) {
                /* The answer comes when the worker is idle again. */
                panel_compact = false;
                panel_compacting = worker.transcript.len;
                if (initialized && worker_is_idle(&worker) && !queue.len && !input.len && !stdin_eof && !approval_pending)
                    agent_panel_compact(&worker);
                waiting_announced = false;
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
            else if (panel_submit_now) panel_step_deadline = 0; /* Nothing to add. */
            panel_submit_now = false;
''')
# The panel keeps the messages written during a turn, where their user can still
# change them. After the tools of a round, where the agent empties its own queue,
# it asks the panel for them: the answer is a prompt, or 0x1d alone for none.
replace('''        struct pollfd pfd[2];
        int nfds = 0;
        int wake_idx = nfds;
        pfd[nfds++] = (struct pollfd){.fd = worker.wake_fd[0], .events = POLLIN};
        int stdin_idx = -1;
        if (!one_shot && initialized && !stdin_eof) {''', '''        if (panel_step) {
            double rem = panel_step_deadline - now_sec();
            int step_ms = rem <= 0.0 ? 0 : (int)(rem * 1000.0) + 1;
            if (timeout_ms < 0 || step_ms < timeout_ms) timeout_ms = step_ms;
        }

        struct pollfd pfd[2];
        int nfds = 0;
        int wake_idx = nfds;
        pfd[nfds++] = (struct pollfd){.fd = worker.wake_fd[0], .events = POLLIN};
        int stdin_idx = -1;
        if (!one_shot && initialized && !stdin_eof) {''')
replace('''        if (one_shot && one_shot_submitted && worker_is_idle(&worker)) break;
''', '''        /* A panel that does not answer in time holds no turn: what it sends
         * later waits in the queue for the next round. */
        if (panel_step && (queue.len || stdin_eof || now_sec() >= panel_step_deadline)) {
            panel_step = false;
            worker_answer_queued_user_drain(&worker, agent_prompt_queue_take_all(&queue));
        }

        if (one_shot && one_shot_submitted && worker_is_idle(&worker)) break;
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

/* What a new process would start with, without loading the model again. The
 * chat before this one is saved, its commands are stopped, and nothing of it is
 * left: tokens, pictures, position of a partial read, count of repeated calls. */
static bool agent_panel_new_chat(agent_worker *w, bool save) {
    const double started = now_sec();
    if (save && agent_worker_needs_save(w)) {
        agent_noninteractive_marker("+PROXIMA_SAVING");
        agent_panel_save(w);
    }
    agent_bash_jobs_free(w);
    w->next_bash_job_id = 0;
    w->more_valid = w->more_bare = w->more_mid_line = false;
    w->more_path[0] = 0;
    w->more_next_line = 0;
    w->more_byte_offset = 0;
    agent_panel_last_call = 0;
    panel_think_worker = NULL;
    char err[160] = {0};
    if (!agent_worker_reset_to_sysprompt(w, err, sizeof(err))) {
        fprintf(stderr, "ds4-agent: new chat failed: %s\\n", err);
        return false;
    }
    fprintf(stderr, "ds4-agent: new chat in %.0f ms\\n", (now_sec() - started) * 1000.0);
    return true;
}

/* The size of a chat that a summary makes smaller. Its recent part stays word
 * for word, so in a shorter one there is nothing to gain from minutes of work.
 * The rule is the one DwarfStar has for a summary in the middle of a call. */
static int agent_panel_compact_from(agent_worker *w) {
    const int ctx = agent_worker_effective_ctx_size(w);
    ds4_tokens sys = {0};
    agent_worker_build_cached_prefix(w, &sys);
    const int from = sys.len + agent_compact_summary_budget(ctx) + 2 * agent_compact_tail_budget(ctx) + 256;
    ds4_tokens_free(&sys);
    return from;
}

/* The chat summarized now, as the engine does by itself when its context is
 * full. The state changes here and not when the worker wakes up: until then an
 * idle agent would say that it is ready. */
static void agent_panel_compact(agent_worker *w) {
    if (!agent_worker_has_user_session(w) || w->transcript.len <= agent_panel_compact_from(w)) return;
    pthread_mutex_lock(&w->mu);
    w->status.state = AGENT_WORKER_COMPACTING;
    w->compact_requested = true;
    pthread_cond_signal(&w->cond);
    agent_wake_locked(w);
    pthread_mutex_unlock(&w->mu);
}

static int run_agent_non_interactive(ds4_engine *engine, agent_config *cfg) {""")
# A summary asked for by the panel that fails leaves the chat as it was. The
# stock agent ends on it, which is right only when a turn needs the room.
replace('        agent_set_error(w, err[0] ? err : "context compaction failed");',
        """        if (getenv("PROXIMA_SESSIONS")) {
            fprintf(stderr, "ds4-agent: context compaction failed: %s\\n", err);
            agent_set_status(w, AGENT_WORKER_IDLE);
            return;
        }
        agent_set_error(w, err[0] ? err : "context compaction failed");""")
replace('    bool one_shot_submitted = false;',
        """    const bool panel_sessions = !one_shot && getenv("PROXIMA_SESSIONS") != NULL;
    const char *panel_cadence_value = getenv("PROXIMA_SNAPSHOT_CADENCE");
    const int panel_cadence = panel_cadence_value ? atoi(panel_cadence_value) : 1;
    unsigned int panel_turns_since_save = 0;
    bool panel_restore_pending = panel_sessions;
    bool approval_pending = false;
    bool panel_submit_now = false;
    bool panel_new_chat = false;
    bool panel_compact = false;
    int panel_compacting = -1; /* Tokens in the chat when its summary was asked for. */
    const bool panel_steps = panel_sessions && getenv("PROXIMA_STEPS") != NULL;
    bool panel_step = false; /* A round waits for the panel, until the deadline. */
    double panel_step_deadline = 0;
    const char *approval_protocol = getenv("PROXIMA_APPROVALS");
    const bool structured_approvals = approval_protocol && !strcmp(approval_protocol, "1");
    if (panel_sessions) {
        agent_noninteractive_marker("+PROXIMA_QUEUE_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_MODE_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_EVENTS_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_SUBMIT_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_NEW_SUPPORTED");
        agent_noninteractive_marker("+PROXIMA_ROUNDS_SUPPORTED");
        if (panel_steps) agent_noninteractive_marker("+PROXIMA_STEPS_SUPPORTED");
        agent_panel_files_init(&worker);
    }
    bool one_shot_submitted = false;""")
replace('        if (one_shot && !one_shot_submitted && initialized) {',
        """        if (panel_restore_pending && initialized && idle) {
            panel_restore_pending = false;
            /* The engine can take a smaller batch than asked, or choose it. */
            char chunk[48];
            snprintf(chunk, sizeof(chunk), "+PROXIMA_CHUNK %d", ds4_session_prefill_cap(worker.session));
            agent_noninteractive_marker(chunk);
            snprintf(chunk, sizeof(chunk), "+PROXIMA_COMPACT_FROM %d", agent_panel_compact_from(&worker));
            agent_noninteractive_marker(chunk);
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
        """            if (panel_compacting >= 0) {
                char compacted[64];
                snprintf(compacted, sizeof(compacted), "+PROXIMA_COMPACTED %d %d", panel_compacting, worker.transcript.len);
                agent_noninteractive_marker(compacted);
                panel_compacting = -1;
            }
            agent_noninteractive_marker("+DWARFSTAR_WAITING");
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
            if (panel_steps && !queue.len && !stdin_eof && !worker_should_interrupt(&worker)) {
                panel_step = true;
                panel_step_deadline = now_sec() + 2.0;
                agent_noninteractive_marker("+PROXIMA_STEP");
                continue;
            }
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
            char *hint = obs.image_count == before ? agent_panel_path_hint(&calls->v[i]) : NULL;
            if (hint) agent_tool_observation_puts(&obs, hint);
            free(hint);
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
}

static void agent_panel_round(int round, int prompt, int cached, double prefill_ms, int generated, double generation_ms) {
    if (!getenv("PROXIMA_SESSIONS")) return;
    char marker[160];
    snprintf(marker, sizeof(marker), "+PROXIMA_ROUND %d %d %d %.0f %d %.0f",
             round, prompt, cached, prefill_ms, generated, generation_ms);
    agent_noninteractive_marker(marker);
}""")
# A chat with pictures is saved without the state of the model, so opening it
# looks at every picture and reads every token again. That takes minutes, and
# the engine says nothing before the text: +PROXIMA_REREAD <pictures done>
# <pictures> <tokens>, at the start and after each picture. PREFILL follows.
replace("""static bool agent_read_image_session(FILE *fp, ds4_engine *engine, uint32_t total,""",
        """static void agent_panel_reread(uint32_t done, uint32_t pictures, uint32_t tokens) {
    if (!getenv("PROXIMA_SESSIONS")) return;
    char marker[80];
    snprintf(marker, sizeof(marker), "+PROXIMA_REREAD %u %u %u", done, pictures, tokens);
    agent_noninteractive_marker(marker);
}

/* The pictures in the stream that starts here. The file stays where it was. */
static uint32_t agent_panel_count_pictures(FILE *fp, uint32_t total) {
    const off_t start = ftello(fp);
    if (start < 0) return 0;
    uint32_t pictures = 0, id, n, len;
    for (uint32_t at = 0; at < total && agent_get_u32(fp, &id);) {
        if (id != UINT32_MAX) {
            at++;
            continue;
        }
        if (!agent_get_u32(fp, &n) || !n || n > total - at ||
            !agent_get_u32(fp, &len) || fseeko(fp, (off_t)len, SEEK_CUR) != 0) break;
        at += n;
        pictures++;
    }
    clearerr(fp);
    return fseeko(fp, start, SEEK_SET) == 0 ? pictures : 0;
}

""" + state + """static bool agent_read_image_session(FILE *fp, ds4_engine *engine, uint32_t total,""")
replace("""    const uint32_t vocab = ds4_engine_vocab_size(engine);
    while ((uint32_t)tokens->len < total) {
        uint32_t id, n, len;""", """    const uint32_t vocab = ds4_engine_vocab_size(engine);
    const uint32_t pictures = agent_panel_count_pictures(fp, total);
    while ((uint32_t)tokens->len < total) {
        uint32_t id, n, len;""")
replace("""        if (!ds4_engine_vision_encode_memory(engine, file.data, len, &embedding, err, err_len) ||
            !ds4_prompt_append_vision(engine, &layout, &span, &embedding, err, err_len)) {""",
        """        /* A picture seen before costs a read of its file, and no notice. */
        bool seen = agent_panel_vision_cached(engine, file.data, len, &embedding);
        if (!seen) agent_panel_reread((uint32_t)images->count, pictures, total);
        if ((!seen && !agent_panel_vision_encode(engine, file.data, len, &embedding, err, err_len)) ||
            !ds4_prompt_append_vision(engine, &layout, &span, &embedding, err, err_len)) {""")
# DwarfStar 18495dcc cuts most pictures into a few more patches than before, and
# refuses a chat whose pictures do not have the size they were saved with: every
# older chat with a screenshot. Give each picture the size it has now.
replace("""        if (span.embedding.token_count != n || (uint64_t)span.token_start + n > (uint32_t)layout.len) {""",
        """        total = total - n + span.embedding.token_count;
        n = span.embedding.token_count;
        if (!n || (uint64_t)span.token_start + n > (uint32_t)layout.len) {""")
replace("""        if (ok && agent_worker_sync_tokens(w, &rebuilt, &images, true, err, err_len) != 0) {""",
        """        const bool restored = ok && has_images && agent_panel_state_load(w, path, &rebuilt, &images);
        if (ok && has_images && !restored)
            agent_panel_reread((uint32_t)images.count, (uint32_t)images.count, hdr.tokens);
        if (ok && !restored && agent_worker_sync_tokens(w, &rebuilt, &images, true, err, err_len) != 0) {""")
replace("""        !ds4_engine_vision_encode_memory(w->engine, file.data, file.len,
                                        &embedding, err, sizeof(err))) {""",
        """        !(agent_panel_vision_cached(w->engine, file.data, file.len, &embedding) ||
          agent_panel_vision_encode(w->engine, file.data, file.len,
                                    &embedding, err, sizeof(err)))) {""")
# DwarfStar writes the state of a chat to /tmp and copies it into the saved chat.
# The panel saves after every turn, so write it in place: the size enters the
# header at the end. A temporary file still replaces the saved chat only when it
# is complete.
replace("""    if (!skip_kv && ds4_session_stage_payload(w->session, &staged,
                                  save_err, sizeof(save_err)) != 0) {""",
        """    const bool direct = !skip_kv && agent_panel_direct_payload(w);
    if (!skip_kv && !direct && ds4_session_stage_payload(w->session, &staged,
                                  save_err, sizeof(save_err)) != 0) {""")
replace("""              (skip_kv || ds4_session_write_staged_payload(&staged, fp,
                                               save_err, sizeof(save_err)) == 0) &&""",
        """              (skip_kv || (direct ?
                  agent_panel_write_payload(w, fp, &payload_bytes, save_err, sizeof(save_err)) :
                  ds4_session_write_staged_payload(&staged, fp,
                                               save_err, sizeof(save_err)) == 0)) &&""")
replace("""              (!has_images || agent_write_image_session(fp, tokens, &w->images)) &&
              fflush(fp) == 0;
    int saved_errno = errno;""", """              (!has_images || agent_write_image_session(fp, tokens, &w->images)) &&
              fflush(fp) == 0;
    if (ok && direct) {
        ds4_kvstore_fill_header(h, (uint8_t)model_id, (uint8_t)quant_bits,
                                ds4_kvstore_reason_code(reason),
                                session_identity ? DS4_KVSTORE_EXT_SESSION_TITLE : 0,
                                (uint32_t)tokens->len, 0,
                                (uint32_t)ds4_session_ctx(w->session),
                                created_at, now, payload_bytes);
        ok = fseeko(fp, 0, SEEK_SET) == 0 && fwrite(h, 1, sizeof(h), fp) == sizeof(h) &&
             fflush(fp) == 0;
    }
    int saved_errno = errno;""")
replace("""                 (save_err[0] ? save_err : "failed to write KV file"));
        unlink(tmp);
    }
""", """                 (save_err[0] ? save_err : "failed to write KV file"));
        unlink(tmp);
    }
    if (ok && has_images) agent_panel_state_save(w, path, tokens);
""")
# The panel measures a turn from these: one line for each piece of generated
# text, in order with the other markers and before +DWARFSTAR_WAITING.
# +PROXIMA_ROUND <round> <prompt tokens> <cached> <prefill ms> <generated> <generation ms>.
# A compaction in the middle of a round gives the same round a second line.
replace("""        agent_trace(w, "generation finished tool_round=%d generated=%d carried=%d context_limited=%d",
                    tool_round, generated, carried_generation, context_limited);
""", """        agent_trace(w, "generation finished tool_round=%d generated=%d carried=%d context_limited=%d",
                    tool_round, generated, carried_generation, context_limited);
        agent_panel_round(tool_round, prompt_for_sync_len, cached, (t_sync1 - t_sync0) * 1000.0,
                          generated, (now_sec() - t0) * 1000.0);
""")
replace("""        int suffix = prompt_for_sync->len - cached;
        agent_trace(w, "prefill tool_round=%d transcript""", """        int suffix = prompt_for_sync->len - cached;
        const int prompt_for_sync_len = prompt_for_sync->len; /* The transcript grows. */
        agent_trace(w, "prefill tool_round=%d transcript""")
replace("""        if (sync_rc == DS4_SESSION_SYNC_INTERRUPTED) {
            agent_publish_system_status(
                w, "Model reading interrupted;""", """        if (sync_rc == DS4_SESSION_SYNC_INTERRUPTED) {
            agent_panel_round(tool_round, prompt_for_sync_len, cached, (t_sync1 - t_sync0) * 1000.0, 0, 0.0);
            agent_publish_system_status(
                w, "Model reading interrupted;""")
# The trace of the panel is a pipe the extension reads for the live counters. It
# needs the numbers: no text of the chat, and not a line for every token read.
replace("""static void agent_trace_escaped(FILE *fp, const char *s, size_t n) {""",
        """static bool agent_panel_light_trace(void) {
    static int light = -1;
    if (light < 0) light = getenv("PROXIMA_SESSIONS") != NULL;
    return light;
}

static void agent_trace_escaped(FILE *fp, const char *s, size_t n) {""")
replace("""                              size_t text_len, int index) {
    if (!w || !w->trace) return;
    pthread_mutex_lock(&w->mu);
""", """                              size_t text_len, int index) {
    if (!w || !w->trace) return;
    if (agent_panel_light_trace()) {
        static double last;
        const double now = now_sec();
        if (now - last < 0.1) return;
        last = now;
        agent_trace(w, "token index=%d id=%d bytes=%zu", index, token, text_len);
        return;
    }
    pthread_mutex_lock(&w->mu);
""")
replace("""                start, tokens->len);
    for (int i = start; i < tokens->len; i++) {
        size_t text_len = 0;
        char *text = ds4_token_text(w->engine, tokens->v[i], &text_len);
        agent_trace_token(""", """                start, tokens->len);
    if (agent_panel_light_trace()) return;
    for (int i = start; i < tokens->len; i++) {
        size_t text_len = 0;
        char *text = ds4_token_text(w->engine, tokens->v[i], &text_len);
        agent_trace_token(""")
replace("""                             const char *text, size_t len) {
    if (!w || !w->trace) return;
    pthread_mutex_lock(&w->mu);
    agent_trace_time(w->trace);
    fprintf(w->trace, " %s=""", """                             const char *text, size_t len) {
    if (!w || !w->trace || agent_panel_light_trace()) return;
    pthread_mutex_lock(&w->mu);
    agent_trace_time(w->trace);
    fprintf(w->trace, " %s=""")
# Two threads write markers: in one piece each, or their lines can mix.
replace("""static void agent_noninteractive_marker(const char *msg) {
    write_all(STDERR_FILENO, msg, strlen(msg));
    write_all(STDERR_FILENO, "\\n", 1);
}""", """static void agent_noninteractive_marker(const char *msg) {
    char line[256];
    int size = snprintf(line, sizeof(line), "%s\\n", msg);
    if (size > 0 && (size_t)size < sizeof(line)) write_all(STDERR_FILENO, line, (size_t)size);
}""")
replace("""        else
            ds4_tokenize_rendered_chat(w->engine, text, &rebuilt);
        expected_tokens = (uint32_t)rebuilt.len;""", """        else {
            if (expected_sha) agent_panel_reread(0, 0, hdr.tokens);
            ds4_tokenize_rendered_chat(w->engine, text, &rebuilt);
        }
        expected_tokens = (uint32_t)rebuilt.len;""")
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
    if (tokens.len > max_tokens - *generated) tokens.len = max_tokens - *generated;
    int rc = worker_accept_generated_tokens(w, &tokens, generated, t0, stream, err, err_len);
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
# "old text anchor not found" costs a local model a whole round: it reads the
# file again and writes the edit again. Say where the text is, or show the lines
# that come closest, so the next call can be the right one.
replace("""/* Old/new editing is intentionally conservative: exact old text must be unique.
""", """typedef struct { const char *raw, *text; size_t raw_len, len; } agent_panel_line;

static size_t agent_panel_split(const char *s, size_t n, agent_panel_line **out) {
    size_t count = 1, k = 0;
    for (size_t i = 0; i < n; i++) count += s[i] == '\\n';
    agent_panel_line *v = xmalloc(count * sizeof(*v));
    for (size_t i = 0; i < n; k++) {
        const char *nl = memchr(s + i, '\\n', n - i);
        size_t len = nl ? (size_t)(nl - (s + i)) : n - i, a = 0, b = len;
        while (a < b && isspace((unsigned char)s[i + a])) a++;
        while (b > a && isspace((unsigned char)s[i + b - 1])) b--;
        v[k] = (agent_panel_line){s + i, s + i + a, len, b - a};
        i += len + 1;
    }
    *out = v;
    return k;
}

static void agent_panel_edit_hint(agent_buf *b, const agent_tool_call *call) {
    const char *path = agent_tool_arg_value(call, "path");
    const char *old = agent_tool_arg_value(call, "old");
    if (!getenv("PROXIMA_SESSIONS") || !path || !old || !*old || strstr(old, "[upto]")) return;
    char err[256], note[160];
    char *data = NULL;
    size_t len = 0, old_len = strlen(old);
    if (agent_read_file_bytes(path, &data, &len, err, sizeof(err)) != 0) return;

    int found = 0;
    size_t line = 1, seen = 0;
    for (size_t at = 0; at + old_len <= len;) {
        const char *hit = agent_memmem_simple(data + at, len - at, old, old_len);
        if (!hit) break;
        size_t pos = (size_t)(hit - data);
        for (; seen < pos; seen++) line += data[seen] == '\\n';
        if (++found > 8) break;
        snprintf(note, sizeof(note), "%s%zu", found == 1 ? "It is at lines " : ", ", line);
        agent_buf_puts(b, note);
        at = pos + 1;
    }
    if (found) {
        agent_buf_puts(b, found > 8 ? " and more" : "");
        agent_buf_puts(b, ". Add the lines around the one you want to old, so it matches once.\\n");
        free(data);
        return;
    }

    agent_panel_line *file, *want;
    size_t nf = agent_panel_split(data, len, &file), nw = agent_panel_split(old, old_len, &want);
    size_t best = 0, best_at = 0, solid = 0;
    for (size_t j = 0; j < nw; j++) solid += want[j].len > 0;
    /* Compare without indentation. Very large files are left to a read. */
    if (nw && nf <= 40000000 / nw) {
        for (size_t i = 0; i < nf; i++) {
            size_t score = 0;
            for (size_t j = 0; j < nw && i + j < nf; j++)
                score += want[j].len && want[j].len == file[i + j].len &&
                         !memcmp(want[j].text, file[i + j].text, want[j].len);
            if (score > best) best = score, best_at = i;
        }
    }
    /* One common line such as a brace is no evidence in a longer text. */
    if (best && best * 3 >= solid) {
        size_t last = best_at + nw < nf ? best_at + nw : nf;
        if (last - best_at > 60) last = best_at + 60;
        snprintf(note, sizeof(note), "The closest text is at lines %zu-%zu (%zu of %zu lines match apart "
                 "from indentation). Copy old exactly from it:\\n", best_at + 1, last, best, solid);
        agent_buf_puts(b, note);
        size_t used = 0;
        for (size_t i = best_at; i < last && used + file[i].raw_len < 6000; i++) {
            agent_buf_append(b, file[i].raw, file[i].raw_len);
            agent_buf_puts(b, "\\n");
            used += file[i].raw_len + 1;
        }
    } else {
        agent_buf_puts(b, "No similar text is in this file. Search for it or read the file before editing again.\\n");
    }
    free(file);
    free(want);
    free(data);
}

/* Old/new editing is intentionally conservative: exact old text must be unique.
""")
replace("""                                  &anchored, err, sizeof(err)))
    {
        free(data);
        agent_buf b = {0};
        agent_buf_puts(&b, "Tool error: ");
        agent_buf_puts(&b, err);
        agent_buf_puts(&b, "\\n");
        return agent_buf_take(&b);
""", """                                  &anchored, err, sizeof(err)))
    {
        free(data);
        agent_buf b = {0};
        agent_buf_puts(&b, "Tool error: ");
        agent_buf_puts(&b, err);
        agent_buf_puts(&b, "\\n");
        agent_panel_edit_hint(&b, call);
        return agent_buf_take(&b);
""")
replace("""                "edit old selector failed before new was generated");
            agent_tool_observation_puts(&observation, "\\n");
""", """                "edit old selector failed before new was generated");
            agent_tool_observation_puts(&observation, "\\n");
            agent_buf hint = {0};
            agent_panel_edit_hint(&hint, &dsml.current);
            if (hint.len) agent_tool_observation_puts(&observation, hint.ptr);
            free(hint.ptr);
""")
# A small model often gets a name nearly right, page.png for pagina.png, and then
# goes through the folder or gives the file up. Name what is really there: the
# closest entries, or the part of the path that does not exist.
replace(dispatch, r"""/* How many letters to change, add or drop to turn one name into the other. */
static size_t agent_panel_distance(const char *a, const char *b) {
    size_t n = strlen(a), m = strlen(b), row[129];
    if (n > 128 || m > 128) return 128;
    for (size_t j = 0; j <= m; j++) row[j] = j;
    for (size_t i = 1; i <= n; i++) {
        size_t corner = row[0];
        row[0] = i;
        for (size_t j = 1; j <= m; j++) {
            size_t same = corner + (tolower((unsigned char)a[i - 1]) != tolower((unsigned char)b[j - 1]));
            corner = row[j];
            size_t near = row[j] < row[j - 1] ? row[j] + 1 : row[j - 1] + 1;
            row[j] = same < near ? same : near;
        }
    }
    return row[m];
}

/* The hint for a path that does not exist, or NULL. The caller frees it. */
static char *agent_panel_path_hint(const agent_tool_call *call) {
    const char *path = agent_tool_arg_value(call, "path");
    struct stat st;
    if (!getenv("PROXIMA_SESSIONS") || !path || !*path || strlen(path) >= PATH_MAX ||
        !stat(path, &st) || errno != ENOENT) return NULL;
    /* The first part of the path that is missing, and the folder it is not in. */
    char dir[PATH_MAX], name[PATH_MAX];
    size_t at = 0, end;
    for (;;) {
        while (path[at] == '/') at++;
        end = at + strcspn(path + at, "/");
        if (end == at) return NULL;
        snprintf(name, sizeof(name), "%.*s", (int)end, path);
        if (stat(name, &st)) break;
        at = end;
    }
    snprintf(dir, sizeof(dir), "%.*s", (int)at, path);
    snprintf(name, sizeof(name), "%.*s", (int)(end - at), path + at);
    bool folder = path[end] == '/';
    /* A new file has no name to correct. */
    if (!folder && !strcmp(agent_panel_name(call), "write")) return NULL;
    DIR *d = opendir(*dir ? dir : ".");
    if (!d) return NULL;
    struct { char name[256]; size_t far; } best[5];
    size_t n = 0;
    const char *ext = strrchr(name, '.');
    struct dirent *de;
    for (int seen = 0; (de = readdir(d)) && seen < 5000; seen++) {
        const char *other = de->d_name, *its = strrchr(other, '.');
        if ((*other == '.' && *name != '.') || !strcmp(other, ".") || !strcmp(other, "..")) continue;
        bool plain = strlen(other) < sizeof(best[0].name);
        for (const char *p = other; *p; p++) plain = plain && (unsigned char)*p >= 32 && *p != 127;
        size_t far = agent_panel_distance(name, other);
        size_t longest = strlen(name) > strlen(other) ? strlen(name) : strlen(other);
        bool kind = !folder && ext && its && !strcasecmp(ext, its);
        if (!plain || !(far * 2 <= longest || (kind && far < 128))) continue;
        if (folder) {
            char full[PATH_MAX + 256];
            snprintf(full, sizeof(full), "%s%s", dir, other);
            if (stat(full, &st) || !S_ISDIR(st.st_mode)) continue;
        }
        size_t k = n < 5 ? n++ : 5;
        while (k && best[k - 1].far > far) {
            if (k < 5) best[k] = best[k - 1];
            k--;
        }
        if (k < 5) snprintf(best[k].name, sizeof(best[k].name), "%s", other), best[k].far = far;
    }
    closedir(d);
    if (!n && !folder) return NULL;
    agent_buf b = {0};
    agent_buf_puts(&b, folder ? "There is no folder " : "There is no ");
    agent_buf_puts(&b, dir);
    agent_buf_puts(&b, name);
    for (size_t i = 0; i < n; i++) {
        agent_buf_puts(&b, i ? ", " : ". The closest names there: ");
        agent_buf_puts(&b, dir);
        agent_buf_puts(&b, best[i].name);
    }
    agent_buf_puts(&b, ".\n");
    return agent_buf_take(&b);
}

static char *agent_panel_path_note(const agent_tool_call *call, char *res) {
    char *hint = res && !strncmp(res, "Tool error", 10) ? agent_panel_path_hint(call) : NULL;
    if (!hint) return res;
    size_t n = strlen(res);
    res = xrealloc(res, n + strlen(hint) + 1);
    strcpy(res + n, hint);
    free(hint);
    return res;
}

""" + dispatch)
# A small model can send the same call again and again, with the same result each
# time. From the second time on, tell it so. A call in between starts the count
# again, so a test run after every edit is never blamed. Polling is expected.
replace(dispatch, r"""static uint64_t agent_panel_hash(uint64_t h, const char *s) {
    for (; s && *s; s++) h = (h ^ (uint8_t)*s) * 1099511628211ULL;
    return (h ^ 0xff) * 1099511628211ULL;
}

static uint64_t agent_panel_last_call; /* Zero: the next call is the first. */

static char *agent_panel_repeat_note(const agent_tool_call *call, char *res) {
    static int times;
    const char *name = agent_panel_name(call);
    if (!getenv("PROXIMA_SESSIONS") || !res) return res;
    if (!strncmp(name, "bash_st", 7) || !strcmp(name, "more")) { agent_panel_last_call = 0; return res; }
    uint64_t h = agent_panel_hash(1469598103934665603ULL, name);
    for (int i = 0; i < call->argc; i++)
        h = agent_panel_hash(agent_panel_hash(h, call->args[i].name), call->args[i].value);
    /* The header of a bash result has a job number and a time of its own. */
    const char *body = !strcmp(name, "bash") ? strchr(res, '\n') : res;
    h = agent_panel_hash(h, body ? body : res);
    times = h == agent_panel_last_call ? times + 1 : 1;
    agent_panel_last_call = h;
    if (times < 2) return res;
    char note[240];
    snprintf(note, sizeof(note), "%s[This call and its result are the same as the last %d time%s. "
             "Do not send it again: use what you have, try something different, or say what blocks you.]\n",
             *res && res[strlen(res) - 1] != '\n' ? "\n" : "", times - 1, times > 2 ? "s" : "");
    size_t n = strlen(res);
    res = xrealloc(res, n + strlen(note) + 1);
    strcpy(res + n, note);
    return res;
}

""" + dispatch)
# An edit that leaves a file the language cannot read is worth knowing at once,
# not three steps later. The check only parses: it never runs the file. It is
# silent when the file is fine, when the tool is missing and for JSX.
replace(dispatch, r"""static char *agent_panel_syntax_note(const agent_tool_call *call, char *res) {
    const char *name = agent_panel_name(call), *path = agent_tool_arg_value(call, "path");
    if (!getenv("PROXIMA_SESSIONS") || !res || !path || (strcmp(name, "edit") && strcmp(name, "write")) ||
        !strncmp(res, "Tool error", 10) || !strncmp(res, "Tool unavailable", 16)) return res;
    static const struct { const char *ext, *tool, *check; } checks[] = {
        {".py", "python3", "python3 -I -c 'import ast,sys\ntry: ast.parse(open(sys.argv[1],\"rb\").read())\n"
                           "except SyntaxError as e: print(f\"line {e.lineno}: {e.msg}\")'"},
        {".json", "python3", "python3 -I -c 'import json,sys\ntry: json.load(open(sys.argv[1],encoding=\"utf-8-sig\"))\n"
                             "except ValueError as e: print(e)'"},
        {".js", "node", "node --check"}, {".mjs", "node", "node --check"}, {".cjs", "node", "node --check"},
        {".sh", "bash", "bash -n"},
    };
    const char *ext = strrchr(path, '.');
    size_t k = 0, n = sizeof(checks) / sizeof(checks[0]);
    while (k < n && (!ext || strcmp(ext, checks[k].ext))) k++;
    if (k == n) return res;
    char err[256], *data = NULL;
    size_t len = 0;
    if (agent_read_file_bytes(path, &data, &len, err, sizeof(err)) != 0) return res;
    /* Comments are common in configuration files, and Node cannot read JSX. */
    bool skip = len > 1024 * 1024 ||
        (!strcmp(ext, ".json") && (agent_memmem_simple(data, len, "//", 2) || agent_memmem_simple(data, len, "/*", 2))) ||
        (!strcmp(checks[k].tool, "node") &&
         (agent_memmem_simple(data, len, "/>", 2) || agent_memmem_simple(data, len, "</", 2)));
    free(data);
    if (skip) return res;
    agent_buf cmd = {0};
    agent_buf_puts(&cmd, "command -v ");
    agent_buf_puts(&cmd, checks[k].tool);
    agent_buf_puts(&cmd, " >/dev/null || exit 0; { ");
    agent_buf_puts(&cmd, checks[k].check);
    agent_buf_puts(&cmd, *path == '/' ? " '" : " './");
    for (const char *p = path; *p; p++) {
        if (*p == '\'') agent_buf_puts(&cmd, "'\\''");
        else agent_buf_append(&cmd, p, 1);
    }
    agent_buf_puts(&cmd, "'; } </dev/null 2>&1");
    FILE *fp = popen(cmd.ptr, "r");
    free(cmd.ptr);
    if (!fp) return res;
    char out[601];
    size_t got = fread(out, 1, sizeof(out) - 1, fp);
    while (fgetc(fp) != EOF) {}
    pclose(fp);
    while (got && isspace((unsigned char)out[got - 1])) got--;
    if (!got) return res;
    while (got && ((unsigned char)out[got] & 0xc0) == 0x80) got--;
    agent_buf b = {0};
    agent_buf_puts(&b, res);
    if (b.len && b.ptr[b.len - 1] != '\n') agent_buf_puts(&b, "\n");
    agent_buf_puts(&b, "[The file was saved, but it now has a syntax error. Fix it before going on.]\n");
    agent_buf_append(&b, out, got);
    agent_buf_puts(&b, "\n");
    free(res);
    return agent_buf_take(&b);
}

""" + dispatch)
replace('        char *res = agent_execute_tool_call(w, &calls->v[i]);\n        agent_panel_result(',
        '        char *res = agent_execute_tool_call(w, &calls->v[i]);\n'
        '        /* Before our notes: they count the repeats, so no two would be the same. */\n'
        '        agent_loop_add_result(round, calls->v[i].name, res);\n'
        '        res = agent_panel_repeat_note(&calls->v[i],\n            agent_panel_syntax_note(&calls->v[i],\n            agent_panel_path_note(&calls->v[i], res)));\n        agent_panel_result(')
# DwarfStar reads the result for its own guard right after the call, where our
# notes are already in it: that reading moved above them.
replace('        agent_loop_add_result(round, calls->v[i].name, res);\n        chatlog_tool(',
        '        chatlog_tool(')
# Now and then Mistral 5 Nano drops a word of another alphabet into a sentence:
# an Arabic word in an Italian reply. DwarfStar's sampling makes it rare; this
# leaves it to the texts that are written in that alphabet.
replace('static int worker_sample_with_mode(', '''/* The first bytes of the letters of non-Latin alphabets, Greek left out: its
 * letters are common in formulas. A token can hold half a letter. */
static bool agent_panel_foreign(const char *s, size_t n) {
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)s[i], d = i + 1 < n ? (unsigned char)s[i + 1] : 0;
        if (c < 0xd0) continue;
        if (c <= 0xdf || c == 0xe0 || (c >= 0xe3 && c <= 0xe9) || (c >= 0xeb && c <= 0xed)) return true;
        if ((c == 0xe1 && d && d < 0xb8) || (c == 0xea && d >= 0xb0)) return true;
        i += c >= 0xf0 ? 3 : 2;
    }
    return false;
}

/* Sampling sometimes drops a word of another alphabet in the middle of a
 * sentence. Enter one only when it is what the model wants most. */
static int agent_panel_script(agent_worker *w, int token) {
    static int enabled = -1;
    if (enabled < 0) enabled = getenv("PROXIMA_SESSIONS") && ds4_engine_is_mistral5(w->engine);
    if (!enabled) return token;
    size_t n = 0;
    char *text = ds4_token_text(w->engine, token, &n);
    bool foreign = text && agent_panel_foreign(text, n);
    free(text);
    if (!foreign) return token;
    /* Already inside such a word, or in a text of that alphabet. */
    for (int i = w->transcript.len - 1; i >= 0 && i >= w->transcript.len - 4; i--) {
        text = ds4_token_text(w->engine, w->transcript.v[i], &n);
        foreign = text && agent_panel_foreign(text, n);
        free(text);
        if (foreign) return token;
    }
    int best = ds4_session_argmax(w->session);
    if (best != token) agent_trace(w, "foreign script token %d replaced by %d", token, best);
    return best;
}

static int worker_sample_with_mode(''')
replace("""    return ds4_session_sample(w->session,
                              greedy ? 0.0f : cfg->gen.sampling.temperature,
                              cfg->gen.sampling.top_k,
                              greedy ? 1.0f : cfg->gen.sampling.top_p,
                              greedy ? 0.0f : cfg->gen.sampling.min_p,
                              rng);""", """    int token = ds4_session_sample(w->session,
                              greedy ? 0.0f : cfg->gen.sampling.temperature,
                              cfg->gen.sampling.top_k,
                              greedy ? 1.0f : cfg->gen.sampling.top_p,
                              greedy ? 0.0f : cfg->gen.sampling.min_p,
                              rng);
    return greedy ? token : agent_panel_script(w, token);""")
# DwarfStar ends a reasoning that repeats itself. Say so in the panel.
replace("""    int rc = worker_accept_generated_tokens(w, &forced, generated, t0, stream, err, err_len);
    ds4_tokens_free(&forced);
    return rc ? -1 : 1;""", """    int rc = worker_accept_generated_tokens(w, &forced, generated, t0, stream, err, err_len);
    ds4_tokens_free(&forced);
    if (!rc) agent_panel_event(w, "loop");
    return rc ? -1 : 1;""")
# The same for whole rounds of reasoning, calls and results. DwarfStar asks the
# model to change approach at the third copy and gives up at the fourth with an
# error, which ends a non-interactive agent and unloads the model: in the panel
# only the turn ends, and the chat goes on from there.
replace('            agent_publish_system_status(w, "Repeated reasoning and tool results. Asking the model to change approach.");',
        '            agent_publish_system_status(w, "Repeated reasoning and tool results. Asking the model to change approach.");\n'
        '            agent_panel_event(w, "loop-round");')
replace('            agent_set_error(w, "Paused after the same reasoning, tool calls and results repeated despite a reminder.");',
        """            if (getenv("PROXIMA_SESSIONS")) {
                agent_panel_event(w, "loop-stop");
                agent_set_status(w, AGENT_WORKER_IDLE);
                return 0;
            }
            agent_set_error(w, "Paused after the same reasoning, tool calls and results repeated despite a reminder.");""")
# Changes to the engine's image encoder for Mistral, compiled into this agent
# only: the checkout stays as it is, also its shaders, so ours follow them in the
# source that Metal compiles. Each group stands alone: when DwarfStar takes or
# moves one, the others stay.
def shader(text):
    lines = ''.join('        "' + line.replace('\\', '\\\\').replace('"', '\\"') + '\\n"\n' for line in text.splitlines())
    return ('    return source;\n}', '    [source appendString:@""\n' + lines + '    ];\n    return source;\n}')
# 1. The batched BF16 product kept its input in half precision, which ends at
#    65504. In the last layer one patch of a large picture, such as a
#    screenshot, can exceed it: the patch turned into NaN and view_image failed.
#    The tiles stay in F32: pull request 1440 of DwarfStar, by a-ratz.
F32_TILES = (here/'vision_f32.metal').read_text()
RANGE = {'ds4_metal.m': [
    shader(F32_TILES),
    ('                "kernel_glm53_mul_mm_bf16_f32", bc_inp, bc_out);',
     '                "kernel_proxima_mul_mm_bf16_f32", bc_inp, bc_out);'),
    ('            [enc setThreadgroupMemoryLength:(bc_out ? 8192u : 6144u) atIndex:0];',
     '            [enc setThreadgroupMemoryLength:12288u atIndex:0];'),
]}
# 2. The attention read every key and value once for each query. Now four queries
#    share them: pull request 1464 of DwarfStar, by mvid.
ATTENTION = (here/'vision_attention.metal').read_text()
SHARED = {'ds4_metal.m': [
    shader(ATTENTION),
    ('    M5_K_VIS_ATTEND,\n', '    M5_K_VIS_ATTEND,\n    M5_K_VIS_ATTEND4,\n    M5_K_VIS_ATTEND16,\n'),
    ('    "kernel_m5_vis_attend",\n',
     '    "kernel_m5_vis_attend",\n    "kernel_proxima_m5_vis_attend4",\n    "kernel_proxima_m5_vis_attend16",\n'),
    ("""    MTLSize grid = MTLSizeMake(rows, heads, 1);
    qwen4_bind b[4];
    return rows && heads &&
        qwen4_bind_tensor(&b[0], q, n, "vision q") &&""",
     """    MTLSize grid = MTLSizeMake(rows, heads, 1);
    /* Small images need the parallelism of one SIMD group per query. */
    const bool wide = rows >= 2048 && heads == 16 && ds4_gpu_device_name_contains("M5 Max");
    const NSUInteger tile = wide ? 16 : rows >= 256 ? 4 : 1;
    const int kernel = wide ? M5_K_VIS_ATTEND16 : rows >= 256 ? M5_K_VIS_ATTEND4 : M5_K_VIS_ATTEND;
    MTLSize queries = MTLSizeMake(((NSUInteger)rows + tile - 1) / tile, heads, 1);
    qwen4_bind b[4];
    return rows && heads &&
        qwen4_bind_tensor(&b[0], q, n, "vision q") &&"""),
    ('        m5_dispatch(M5_K_VIS_ATTEND, &args, sizeof(args), b, 4, grid, MTLSizeMake(32,1,1));',
     '        m5_dispatch(kernel, &args, sizeof(args), b, 4, queries, MTLSizeMake(32, wide ? 4 : 1, 1));'),
]}
# 3. The products before and after the layers run on the GPU.
PRODUCTS = {'ds4.c': [
        ('static int mistral5_vision_encode_image(\n', """static void m5_vis_mm(const ds4_model *vm, const ds4_tensor *w, const float *x, float *y,
                      uint32_t rows, bool gpu) {
#ifdef DS4_HAS_MISTRAL5_GPU
    if (gpu && w->type == DS4_TENSOR_BF16 && w->ndim == 2 && rows > 8u) {
        const uint64_t in = (uint64_t)rows * w->dim[0] * sizeof(float);
        const uint64_t out = (uint64_t)rows * w->dim[1] * sizeof(float);
        ds4_gpu_tensor *a = ds4_gpu_tensor_alloc(in), *b = ds4_gpu_tensor_alloc(out);
        const bool ok = a && b && ds4_gpu_tensor_write(a, 0, x, in) &&
            ds4_gpu_glm53_matmul_bf16(b, vm->map, vm->size, w->abs_offset,
                                      (uint32_t)w->dim[0], (uint32_t)w->dim[1], a, rows) &&
            ds4_gpu_tensor_read(b, 0, y, out);
        ds4_gpu_tensor_free(a);
        ds4_gpu_tensor_free(b);
        if (ok) return;
    }
#else
    (void)gpu;
#endif
    m5_vis_mm_mt(vm, w, x, y, rows);
}

static int mistral5_vision_encode_image(
"""),
        ('    m5_vis_mm_mt(vm, vw->patch_conv, patches.patches, h, Np);', '    m5_vis_mm(vm, vw->patch_conv, patches.patches, h, Np, gpu);'),
        ('    m5_vis_mm_mt(vm, vw->patch_merger, merged_in, merged, Nm);', '    m5_vis_mm(vm, vw->patch_merger, merged_in, merged, Nm, gpu);'),
        ('    m5_vis_mm_mt(vm, vw->proj0_w, merged, p0, Nm);', '    m5_vis_mm(vm, vw->proj0_w, merged, p0, Nm, gpu);'),
        ('    m5_vis_mm_mt(vm, vw->proj2_w, p0, p2, Nm);', '    m5_vis_mm(vm, vw->proj2_w, p0, p2, Nm, gpu);'),
]}
# --power has no effect on Mistral: only the graph of DeepSeek V4 sleeps between
# its commands. The same duty cycle here, after each pass of the model. A pass
# over a long prompt takes seconds, and so does its pause: a stop ends it.
POWER = {'ds4.c': [
    ("""static bool m5_graph_forward_tokens_ex(ds4_m5_gpu_graph *g, const ds4_model *m, const ds4_weights *w,
                                       const int *tokens, uint32_t n_tokens, bool all_logits,
                                       float *logits_out, int32_t *argmax_out) {
""", """static bool m5_graph_forward_tokens_run(ds4_m5_gpu_graph *g, const ds4_model *m, const ds4_weights *w,
                                       const int *tokens, uint32_t n_tokens, bool all_logits,
                                       float *logits_out, int32_t *argmax_out) {
"""),
    ('            return m5_graph_forward_tokens_ex(g, m, w, tokens, n_tokens, all_logits, logits_out, argmax_out);',
     '            return m5_graph_forward_tokens_run(g, m, w, tokens, n_tokens, all_logits, logits_out, argmax_out);'),
    ('static double now_sec(void) {', 'static int m5_power_percent = 100;\nstatic ds4_session_cancel_fn m5_power_cancel;\nstatic void *m5_power_cancel_ud;\n\nstatic double now_sec(void) {'),
    ("""static bool m5_graph_forward_tokens(ds4_m5_gpu_graph *g, const ds4_model *m, const ds4_weights *w,
                                    const int *tokens, uint32_t n_tokens, bool all_logits, float *logits_out) {
""", """static bool m5_graph_forward_tokens_ex(ds4_m5_gpu_graph *g, const ds4_model *m, const ds4_weights *w,
                                       const int *tokens, uint32_t n_tokens, bool all_logits,
                                       float *logits_out, int32_t *argmax_out) {
    const double started = now_sec();
    const bool ok = m5_graph_forward_tokens_run(g, m, w, tokens, n_tokens, all_logits, logits_out, argmax_out);
    if (ok && m5_power_percent < 100) {
        double rest = (now_sec() - started) * (100 - m5_power_percent) / m5_power_percent;
        for (; rest > 0.0 && !(m5_power_cancel && m5_power_cancel(m5_power_cancel_ud)); rest -= 0.05)
            sleep_sec(rest < 0.05 ? rest : 0.05);
    }
    return ok;
}

static bool m5_graph_forward_tokens(ds4_m5_gpu_graph *g, const ds4_model *m, const ds4_weights *w,
                                    const int *tokens, uint32_t n_tokens, bool all_logits, float *logits_out) {
"""),
    ('    if (e->power_percent > 100) e->power_percent = 100;\n', '    if (e->power_percent > 100) e->power_percent = 100;\n    m5_power_percent = e->power_percent;\n'),
    ('    s->cancel = fn;\n    s->cancel_ud = ud;\n', '    s->cancel = fn;\n    s->cancel_ud = ud;\n    m5_power_cancel = fn;\n    m5_power_cancel_ud = ud;\n'),
    ('    s->engine->power_percent = power_percent;\n', '    s->engine->power_percent = power_percent;\n    m5_power_percent = power_percent;\n'),
]}
# Choosing a token looks at the whole vocabulary several times: about a
# millisecond, twice for each step with MTP, while the GPU waits. With min-p only
# a few tokens count, and most blocks of the vocabulary hold none of them.
SAMPLING = {'ds4.c': [
    ("""static int sample_full_vocab(
""", """/* The token sample_full_vocab chooses with top-p off, from the same random
 * number, without the blocks of the vocabulary where nothing passes min-p.
 * -1, before the random number is drawn, when that needs the long way. */
static int sample_min_p_blocks(const float *logits, uint32_t n_vocab, float temperature,
                               float min_p, uint64_t *rng, float *prob_scratch) {
    enum { BLOCK = 512, BLOCKS = 1024 };
    float top[BLOCKS];
    const uint32_t blocks = (n_vocab + BLOCK - 1u) / BLOCK;
    if (blocks > BLOCKS || !(min_p > 1e-6f && min_p < 1.0f)) return -1;
    float max_logit = DS4_NEG_INF;
    for (uint32_t b = 0; b < blocks; b++) {
        const uint32_t from = b * BLOCK, to = from + BLOCK < n_vocab ? from + BLOCK : n_vocab;
        float m = DS4_NEG_INF;
        for (uint32_t i = from; i < to; i++) m = logits[i] > m ? logits[i] : m;
        top[b] = m;
        if (m > max_logit) max_logit = m;
    }
    if (!(max_logit > -1e29f && max_logit < 1e29f)) return -1;
    /* A little below the boundary: what is above it is checked one by one. */
    const float reach = max_logit + temperature * (logf(min_p) - 0.01f);
    float sum = 0.0f;
    for (uint32_t b = 0; b < blocks; b++) {
        if (top[b] < reach) continue;
        const uint32_t from = b * BLOCK, to = from + BLOCK < n_vocab ? from + BLOCK : n_vocab;
        for (uint32_t i = from; i < to; i++) {
            const float v = logits[i];
            prob_scratch[i] = -1.0f;
            if (!isfinite(v) || v < reach) continue;
            const float p = expf((v - max_logit) / temperature);
            if (p < min_p) continue;
            prob_scratch[i] = p;
            sum += p;
        }
    }
    if (!(sum > 0.0f) || !isfinite(sum)) return -1;
    float r = sample_rng_f32(rng) * sum;
    int best = 0;
    bool found = false;
    for (uint32_t b = 0; b < blocks; b++) {
        if (top[b] < reach) continue;
        const uint32_t from = b * BLOCK, to = from + BLOCK < n_vocab ? from + BLOCK : n_vocab;
        for (uint32_t i = from; i < to; i++) {
            const float p = prob_scratch[i];
            if (p < 0.0f) continue;
            if (!found && logits[i] == max_logit) {
                best = (int)i;
                found = true;
            }
            r -= p;
            if (r <= 0.0f) return (int)i;
        }
    }
    return best;
}

static int sample_full_vocab(
"""),
    ("""        float       *prob_scratch) {
    float max_logit = DS4_NEG_INF;
    int best = 0;
    uint32_t finite = 0;
""", """        float       *prob_scratch) {
    if (top_p >= 1.0f) {
        const int token = sample_min_p_blocks(logits, n_vocab, temperature, min_p, rng, prob_scratch);
        if (token >= 0) return token;
    }
    float max_logit = DS4_NEG_INF;
    int best = 0;
    uint32_t finite = 0;
"""),
]}
# Not a reason to stop: a new revision may have repaired or moved this code.
files = {'ds4_agent.c': (original, source)}
for edits, missing in (
        (RANGE, 'the BF16 product changed upstream; its F32 tiles were left out. Check that a large screenshot opens.'),
        (SHARED, 'the attention of the image encoder changed upstream; the faster one was left out.'),
        (PRODUCTS, 'the image encoder of Mistral changed upstream; its first and last products stay on the CPU.'),
        (POWER, 'the graph of Mistral changed upstream; GPU power below 100% may not slow it down.'),
        (SAMPLING, 'the choice of a token changed upstream; the faster one was left out.')):
    engine = {name: files[name][1] if name in files else (root/name).read_text() for name in edits}
    if not all(engine[name].count(old) == 1 for name, pairs in edits.items() for old, _ in pairs):
        print('Note: ' + missing, file=sys.stderr)
        continue
    for name, pairs in edits.items():
        text = engine[name]
        for old, new in pairs:
            text = text.replace(old, new)
        files[name] = (files[name][0] if name in files else engine[name], text)
# The key of a stored picture covers the code that encodes it, as it is compiled.
part = files.get('ds4.c', ('', (root/'ds4.c').read_text()))[1].partition('static void *m5_vis_mm_worker(')[2]
head, _, tail = part.partition('static int mistral5_vision_encode_image(\n')
metal = files.get('ds4_metal.m', ('', ''))[1]
encoder = hashlib.sha1((head + tail.partition('\n}\n')[0] + (root/'ds4_image.c').read_text() + ''.join(
    text for name, text in (('kernel_proxima_mul_mm_bf16_f32', F32_TILES), ('kernel_proxima_m5_vis_attend4', ATTENTION))
    if name in metal)).encode()).hexdigest()[:12]
files['ds4_agent.c'] = (original, files['ds4_agent.c'][1].replace('@ENCODER@', encoder))
if '--patch' in sys.argv:
    out = Path(sys.argv[sys.argv.index('--patch') + 1])
    out.write_text(''.join(line for name, (old, new) in sorted(files.items())
                           for line in difflib.unified_diff(old.splitlines(True), new.splitlines(True), 'a/' + name, 'b/' + name)))
    print(out)
    sys.exit(0)
commands = subprocess.check_output(['make','-nB','ds4-agent'],cwd=root,text=True).splitlines()
with TemporaryDirectory(dir=target.parent) as folder:
    objects = {}
    jobs = []
    for name, (_, text) in files.items():
        src = Path(folder)/('panel-' + name)
        src.write_text(text)
        stem = name.rsplit('.', 1)[0]
        command, = [shlex.split(line) for line in commands if line.endswith(f' -o {stem}.o {name}')]
        if name == 'ds4_agent.c' and '--test' in sys.argv:
            (Path(folder)/'panel.c').write_text(text)
            src = Path(__file__).resolve().parents[1] / 'test' / 'companion.c'
            command[-3:-3] = ['-Wno-unused-function','-I',folder]
        objects[stem + '.o'] = str(Path(folder)/('panel-' + stem + '.o'))
        jobs.append(command[:-2]+[objects[stem + '.o'],str(src),'-I',str(root)])
    link_cmd, = [shlex.split(line) for line in commands if ' -o ds4-agent ds4_agent.o ' in line]
    running = [subprocess.Popen(job,cwd=root) for job in jobs]
    if any([job.wait() for job in running]):
        sys.exit('The patched source does not compile')
    if '--check' in sys.argv:
        print('Panel patch applies and compiles against', root)
        sys.exit(0)
    binary = Path(folder) / target.name
    link_cmd[link_cmd.index('ds4-agent')] = str(binary)
    link_cmd = [objects.get(part, part) for part in link_cmd]
    subprocess.run(link_cmd,cwd=root,check=True)
    if '--test' in sys.argv:
        subprocess.run([str(binary)], cwd=folder, check=True)
        sys.exit(0)
    binary.replace(target)
