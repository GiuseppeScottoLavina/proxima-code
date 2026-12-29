/* Run the generated agent's parser and dispatch with no second model loaded.
 * The substitutes are the architecture check, which normally reads the GGUF, and
 * an image encoder that makes three tokens of any picture. */
#define DS4_AGENT_TEST
#define DS4_AGENT_TEST_NO_MAIN
#define ds4_engine_is_mistral5 test_is_mistral
#define ds4_engine_vocab_size test_vocab_size
#define ds4_engine_vision_encode_memory test_encode
#define ds4_prompt_append_vision test_append_vision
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
    char round[41] = {0};
    agent_tool_observation obs = agent_execute_tool_observation(w, &p.calls, round);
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

static char *run_json(agent_worker *w, const char *name, const char *json) {
    agent_tool_call call = {.name = xstrdup(name)};
    AGENT_TEST_ASSERT(agent_mistral_args(&call, json));
    char *res = agent_panel_repeat_note(&call, agent_panel_syntax_note(&call,
        agent_panel_path_note(&call, agent_execute_tool_call(w, &call))));
    agent_tool_call_free(&call);
    return res;
}

static void expect(char *res, const char *wanted, const char *unwanted) {
    if (!strstr(res, wanted) || (unwanted && strstr(res, unwanted)))
        fprintf(stderr, "wanted: %s\nunwanted: %s\ngot: %s\n", wanted, unwanted ? unwanted : "-", res);
    AGENT_TEST_ASSERT(strstr(res, wanted) && !(unwanted && strstr(res, unwanted)));
    free(res);
}

/* A failed edit names the lines to use, without a new read of the file. */
static void check_edit_hint(agent_worker *w) {
    FILE *f = fopen("edit.py", "w");
    if (!f) return;
    fputs("def a():\n    x = 1\n    return x\n\ndef b():\n    x = 1\n    return x + 1\n", f);
    fclose(f);
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"    x = 1\",\"new\":\"y\"}"),
           "It is at lines 2, 6. Add the lines around", NULL);
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"def b():\\n  x = 1\\n  return x + 1\",\"new\":\"y\"}"),
           "lines 5-7 (3 of 3 lines match apart from indentation). Copy old exactly from it:\n"
           "def b():\n    x = 1\n    return x + 1\n", NULL);
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"class Z:\\n    pass\",\"new\":\"y\"}"),
           "No similar text is in this file", "closest");
    /* The right edit is not touched, and an empty or missing file is no crash. */
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"return x + 1\",\"new\":\"return x + 2\"}"),
           "edit.py", "closest");
    f = fopen("empty.py", "w");
    if (f) fclose(f);
    expect(run_json(w, "edit", "{\"path\":\"empty.py\",\"old\":\"a\",\"new\":\"b\"}"), "No similar text", NULL);
    expect(run_json(w, "edit", "{\"path\":\"nowhere.py\",\"old\":\"a\",\"new\":\"b\"}"), "Tool error", "similar");
}

/* A name nearly right is answered with the names that are really there. */
static void check_path_hint(agent_worker *w) {
    mkdir("shots", 0700); mkdir("shots/views", 0700); mkdir("shots/viewers", 0700); mkdir("shots/bin", 0700);
    static const char *const files[] = {"shots/pagina.png", "shots/ui-very-different.png", "shots/notes.txt",
        "shots/.page.png", "shots/Pag\x07ina.png", "shots/views/export.js"};
    for (size_t i = 0; i < sizeof(files) / sizeof(files[0]); i++) {
        FILE *f = fopen(files[i], "w");
        AGENT_TEST_ASSERT(f != NULL);
        fclose(f);
    }
    expect(run_json(w, "read", "{\"path\":\"shots/page.png\"}"),
           "There is no shots/page.png. The closest names there: shots/pagina.png, shots/ui-very-different.png.\n", NULL);
    expect(run_json(w, "edit", "{\"path\":\"./shots/note.txt\",\"old\":\"a\",\"new\":\"b\"}"), "there: ./shots/notes.txt.\n", "png");
    /* The part of the path that is missing, and only folders for a folder. */
    expect(run_json(w, "read", "{\"path\":\"shots/view/export.js\"}"),
           "There is no folder shots/view. The closest names there: shots/views, shots/viewers.\n", NULL);
    expect(run_json(w, "list", "{\"path\":\"shots/nothing-like-it/\"}"), "There is no folder shots/nothing-like-it.\n", "closest");
    expect(run_json(w, "read", "{\"path\":\"shots/zzzzzzzzzz\"}"), "Tool error", "There is no");
    /* What exists, a new file and an empty path have nothing to correct. */
    expect(run_json(w, "read", "{\"path\":\"shots/notes.txt\"}"), "notes.txt", "There is no");
    expect(run_json(w, "write", "{\"path\":\"shots/note.txt\",\"content\":\"a\"}"), "Wrote", "There is no");
    expect(run_json(w, "read", "{\"path\":\"\"}"), "Tool error", "There is no");
    char path[400] = "shots/"; memset(path + 6, 'a', 300); strcpy(path + 306, ".png");
    agent_tool_call call = {.name = xstrdup("view_image")};
    char json[440]; snprintf(json, sizeof(json), "{\"path\":\"%s\"}", path);
    AGENT_TEST_ASSERT(agent_mistral_args(&call, json));
    free(agent_panel_path_hint(&call));
    agent_tool_call_free(&call);
    AGENT_TEST_ASSERT(agent_panel_distance("pagina", "page") == 3 && agent_panel_distance("UI", "ui") == 0 &&
                      agent_panel_distance("", "abc") == 3);
}

/* The same call with the same result is remarked from the second time on. */
static void check_repeat_note(agent_worker *w) {
    const char *note = "[This call and its result are the same as the last ";
    expect(run_json(w, "list", "{\"path\":\".\"}"), "edit.py", note);
    expect(run_json(w, "list", "{\"path\":\".\"}"), "the last 1 time. Do not", NULL);
    expect(run_json(w, "list", "{\"path\":\".\"}"), "the last 2 times. Do not", NULL);
    expect(run_json(w, "read", "{\"path\":\"edit.py\"}"), "def a", note);
    expect(run_json(w, "list", "{\"path\":\".\"}"), "edit.py", note);
    /* A command is compared by its output: its header has a job and a time. */
    expect(run_json(w, "bash", "{\"command\":\"echo same; exit 3\"}"), "same", note);
    expect(run_json(w, "bash", "{\"command\":\"echo same; exit 3\"}"), note, NULL);
    expect(run_json(w, "bash", "{\"command\":\"echo x >> grow; wc -c < grow\"}"), "2", note);
    expect(run_json(w, "bash", "{\"command\":\"echo x >> grow; wc -c < grow\"}"), "4", note);
}

/* DwarfStar stops a turn that repeats whole rounds. Our notes count the repeats
 * inside the result, so its digest has to be taken before they are added. */
static void check_loop_round(agent_worker *w) {
    agent_tool_call call = {.name = xstrdup("list")};
    AGENT_TEST_ASSERT(agent_mistral_args(&call, "{\"path\":\".\"}"));
    agent_tool_calls calls = {.v = &call, .len = 1, .cap = 1};
    agent_tool_loop loop = {0};
    for (int copies = 1; copies <= 4; copies++) {
        char round[41] = "the same reasoning";
        agent_tool_observation obs = agent_execute_tool_observation(w, &calls, round);
        AGENT_TEST_ASSERT(obs.part_count == 1);
        AGENT_TEST_ASSERT(copies == 1 || strstr(obs.parts[0].text, "[This call and its result are the same"));
        AGENT_TEST_ASSERT(agent_loop_record_round(&loop, round) == copies);
        agent_tool_observation_free(&obs);
    }
    agent_tool_call_free(&call);
}

/* A file that no longer parses is reported with the edit that broke it. */
static void check_syntax_note(agent_worker *w) {
    const char *note = "it now has a syntax error";
    expect(run_json(w, "write", "{\"path\":\"it's ok.py\",\"content\":\"def f():\\n    return 1\\n\"}"), "Wrote", note);
    expect(run_json(w, "edit", "{\"path\":\"it's ok.py\",\"old\":\"f():\",\"new\":\"f(:\"}"), note, NULL);
    expect(run_json(w, "write", "{\"path\":\"a.json\",\"content\":\"{\\\"a\\\": 1,}\"}"), note, NULL);
    expect(run_json(w, "write", "{\"path\":\"b.json\",\"content\":\"// note\\n{\\\"a\\\": 1,}\"}"), "Wrote", note);
    expect(run_json(w, "write", "{\"path\":\"a.txt\",\"content\":\"def f(:\"}"), "Wrote", note);
    expect(run_json(w, "write", "{\"path\":\"a.sh\",\"content\":\"if true; then\\n\"}"), note, NULL);
    if (system("command -v node >/dev/null") == 0) {
        expect(run_json(w, "write", "{\"path\":\"a.js\",\"content\":\"const a = ;\"}"), note, NULL);
        expect(run_json(w, "write", "{\"path\":\"b.js\",\"content\":\"import a from './c.js';\\nexport const b = a;\"}"), "Wrote", note);
        expect(run_json(w, "write", "{\"path\":\"c.js\",\"content\":\"const a = <b>x</b>;\"}"), "Wrote", note);
    }
}

/* Letters of other alphabets, and what looks like them but belongs in any text. */
static void check_foreign(void) {
    const char *yes[] = {"同一", "الحالية", "แก้", "כדי", "привет", "かな", "한", "\xe0\xb8"};
    const char *no[] = {"perché è già", "μ Σ", "→ … “x” €", "✅ 😀 ️", "ệ ạ", "─│", ""};
    for (size_t i = 0; i < 8; i++) AGENT_TEST_ASSERT(agent_panel_foreign(yes[i], strlen(yes[i])));
    for (size_t i = 0; i < 7; i++) {
        if (agent_panel_foreign(no[i], strlen(no[i]))) fprintf(stderr, "foreign: %s\n", no[i]);
        AGENT_TEST_ASSERT(!agent_panel_foreign(no[i], strlen(no[i])));
    }
}

int test_vocab_size(ds4_engine *engine) {
    (void)engine;
    return 1000;
}

int test_encode(ds4_engine *engine, const uint8_t *bytes, size_t len, ds4_vision_embedding *out,
                char *err, size_t err_len) {
    (void)engine; (void)bytes; (void)len; (void)err; (void)err_len;
    out->token_count = 3;
    return 1;
}

int test_append_vision(ds4_engine *engine, ds4_tokens *tokens, ds4_vision_span *span,
                       ds4_vision_embedding *embedding, char *err, size_t err_len) {
    (void)engine; (void)err; (void)err_len;
    span->token_start = (uint32_t)tokens->len;
    span->embedding = *embedding;
    for (uint32_t i = 0; i < embedding->token_count; i++) ds4_tokens_push(tokens, 7);
    return 1;
}

/* Opening a chat with pictures says how many there are before the first one,
 * then counts them, and reads the same tokens as before. */
static void check_reread(void) {
    FILE *session = tmpfile(), *said = tmpfile();
    if (!session || !said) exit(1);
    const uint32_t stream[] = {1, 2, UINT32_MAX, 3, 4, 0x04030201, 5, UINT32_MAX, 3, 4, 0x04030201};
    for (size_t i = 0; i < sizeof(stream) / sizeof(stream[0]); i++) agent_put_u32(session, stream[i]);
    rewind(session);
    AGENT_TEST_ASSERT(agent_panel_count_pictures(session, 9) == 2 && ftello(session) == 0);
    ds4_tokens tokens = {0};
    agent_images images = {0};
    char err[80] = {0}, text[400] = {0};
    fflush(stderr);
    int console = dup(STDERR_FILENO);
    dup2(fileno(said), STDERR_FILENO);
    bool ok = agent_read_image_session(session, NULL, 9, &tokens, &images, err, sizeof(err));
    fflush(stderr);
    dup2(console, STDERR_FILENO);
    close(console);
    rewind(said);
    AGENT_TEST_ASSERT(fread(text, 1, sizeof(text) - 1, said) > 0);
    AGENT_TEST_ASSERT(ok && tokens.len == 9 && images.count == 2);
    AGENT_TEST_ASSERT(!strcmp(text, "+PROXIMA_REREAD 0 2 9\n+PROXIMA_REREAD 1 2 9\n+PROXIMA_REREAD 2 2 9\n"));
    agent_images_free(&images);
    ds4_tokens_free(&tokens);
    fclose(session);
    fclose(said);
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
    check_edit_hint(&w);
    check_path_hint(&w);
    check_repeat_note(&w);
    check_loop_round(&w);
    check_syntax_note(&w);
    check_foreign();
    check_reread();
    mistral = false;
    check_read(&w, "{\"path\":\"two words.txt\"}", "lines 1-500 ");
    free(w.out);
    pthread_mutex_destroy(&w.mu);
    if (agent_test_failures) return 1;
    puts("Agent unit tests and Proxima Mistral protocol passed.");
    return 0;
}
