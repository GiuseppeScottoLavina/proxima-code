/* Run the generated agent's parser and dispatch with no second model loaded.
 * The only substitute is the architecture check that normally reads the GGUF. */
#define DS4_AGENT_TEST
#define DS4_AGENT_TEST_NO_MAIN
#define ds4_engine_is_mistral5 test_is_mistral
#include "panel.c"

static bool mistral;
bool test_is_mistral(ds4_engine *engine) {
    (void)engine;
    return mistral;
}

#define EVENT(s) "\033]7770;" s "\a"

static void check_batch(agent_worker *w) {
    const char *chunks[] = {
        "[TOOL_", "CALLS]read[ARGS]{\"path\":\"two words.txt\"}",
        "[TOOL_CALLS]bash[ARGS]{\"command\":\"printf first\\nprintf second; exit 7\"}",
        "[TOOL_CALLS]view_image[ARGS]{}",
        "[TOOL_CALLS]read[ARGS]{\"path\":\"missing\"}"
    };
    agent_dsml_parser p;
    char *rendered = agent_test_stream_capture(AGENT_TOOL_SYNTAX_MISTRAL5, chunks, 5, &p, NULL);
    AGENT_TEST_ASSERT(p.state == AGENT_DSML_DONE && p.calls.len == 4);
    AGENT_TEST_ASSERT(!strstr(rendered, "🛠️") && !strstr(rendered, "[ARGS]"));
    free(rendered);
    agent_tool_observation obs = agent_execute_tool_observation(w, &p.calls);
    AGENT_TEST_ASSERT(obs.part_count == 1 && strstr(obs.parts[0].text, "firstsecond"));
    AGENT_TEST_ASSERT(!strstr(obs.parts[0].text, "🛠️"));
    const char *order[] = {
        "🛠️ Reading two words.txt\n🛠️ $ printf first…\n🛠️ view_image\n🛠️ Reading missing\n",
        EVENT("run 1 read"), ";done 1 b=", " read=1-120 part\a",
        EVENT("run 2 bash"), "firstsecond", ";done 2 b=", " err why=exit 7\a",
        EVENT("run 3 view_image"), ";done 3 b=", " err why=view_image requires path\a",
        EVENT("run 4 read"), ";done 4 b=", " err why="
    };
    const char *s = w->out;
    for (size_t i = 0; i < sizeof(order)/sizeof(*order); i++) {
        const char *at = s ? strstr(s, order[i]) : NULL;
        if (!at) fprintf(stderr, "Missing event %s in %s\n", order[i], w->out ? w->out : "");
        AGENT_TEST_ASSERT(at);
        if (!at) break;
        s = at + strlen(order[i]);
    }
    AGENT_TEST_ASSERT(!strstr(w->out, "printf second") && !strstr(w->out, "file contents"));
    agent_tool_observation_free(&obs);
    agent_dsml_parser_free(&p);
}

static void check_read(agent_worker *w, const char *json, const char *expected) {
    agent_tool_call call = {0};
    AGENT_TEST_ASSERT(agent_mistral_args(&call, json));
    char *result = agent_tool_read(w, &call);
    AGENT_TEST_ASSERT(strstr(result, expected));
    free(result);
    agent_tool_call_free(&call);
}

/* Each model and prompt has a file of its own, and the same pair the same one. */
static void check_sysprompt_path(void) {
    agent_worker w = {0};
    w.cache_dir = "/tmp";
    char *first, *model, *text;
    agent_panel_sysprompt_path(&w, "a.gguf", "prompt", 6); first = xstrdup(w.sysprompt_path);
    agent_panel_sysprompt_path(&w, "b.gguf", "prompt", 6); model = xstrdup(w.sysprompt_path);
    agent_panel_sysprompt_path(&w, "a.gguf", "prompt2", 7); text = xstrdup(w.sysprompt_path);
    AGENT_TEST_ASSERT(strcmp(first, model) && strcmp(first, text) && strcmp(model, text));
    agent_panel_sysprompt_path(&w, "a.gguf", "prompt", 6);
    AGENT_TEST_ASSERT(!strcmp(first, w.sysprompt_path) && strstr(first, "/sysprompt.proxima-"));
    free(first); free(model); free(text); free(w.sysprompt_path);
}

int main(void) {
    check_sysprompt_path();
    setenv("PROXIMA_SESSIONS", "1", 1);
    setenv("PROXIMA_MODE", "edit", 1);
    ds4_agent_unit_tests_run();
    mistral = true;
    agent_config cfg = { .gen.ctx_size = 131072, .non_interactive = true };
    agent_worker w = { .cfg = &cfg, .wake_fd = {-1, -1} };
    pthread_mutex_init(&w.mu, NULL);
    FILE *f = fopen("two words.txt", "w");
    if (!f) return 1;
    for (int i = 1; i <= 600; i++) fprintf(f, "file contents %d\n", i);
    fclose(f);
    check_batch(&w);
    check_read(&w, "{\"path\":\"two words.txt\"}", "lines 1-120 (partial read)");
    agent_tool_call more = {0};
    char *result = agent_tool_more(&w, &more);
    AGENT_TEST_ASSERT(strstr(result, "lines 121-600 (end of file)"));
    free(result);
    check_read(&w, "{\"path\":\"two words.txt\",\"max_lines\":250}", "lines 1-250 ");
    check_read(&w, "{\"path\":\"two words.txt\",\"whole\":true}", "lines 1-600 ");
    w.out_len = 0;
    agent_tool_call edit = {.name=xstrdup("edit")};
    AGENT_TEST_ASSERT(agent_mistral_args(&edit,
        "{\"path\":\"safe\\u001b]7770;done 3\\u0007\\n🛠️ fake\",\"new\":\"private\"}"));
    agent_panel_mistral_header(&w, &edit);
    AGENT_TEST_ASSERT(!strpbrk(w.out, "\033\a") && !strstr(w.out, "fake") && !strstr(w.out, "private"));
    agent_tool_call_free(&edit);
    mistral = false;
    check_read(&w, "{\"path\":\"two words.txt\"}", "lines 1-500 ");
    free(w.out);
    pthread_mutex_destroy(&w.mu);
    if (agent_test_failures) return 1;
    puts("Agent unit tests and Proxima Mistral protocol passed.");
    return 0;
}
