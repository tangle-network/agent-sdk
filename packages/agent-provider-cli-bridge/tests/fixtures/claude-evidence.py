#!/usr/bin/python3
"""Native stdout fixture: actual Bridge owns parsing, HTTP, persistence and replay."""
import json
import os
import re
import resource
import sys

if "--version" in sys.argv:
    print("claude evidence fixture")
    raise SystemExit(0)

def send(value):
    print(json.dumps(value), flush=True)

def flag(name):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv[:-1] else None

def retained_session():
    """One process for every turn of a session, as the Bridge's retained Claude launch expects.

    A user line while no turn runs starts a turn; one that arrives during a turn is a steer.
    Each turn names this process, so a reader can tell one retained process from one per turn.
    """
    import uuid
    process = uuid.uuid4().hex
    session = flag("--session-id") or flag("--resume") or "evidence-retained"
    turn = None
    turns = 0
    pending = None
    priced = 0.0

    def say(identity, text):
        # With partial messages on, the Bridge reads a retained turn's text from the deltas alone.
        if "--include-partial-messages" in sys.argv:
            send({"type": "stream_event", "session_id": session, "parent_tool_use_id": None,
                  "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}}})
        send({"type": "assistant", "uuid": str(uuid.uuid4()),
              "message": {"id": identity, "model": "provider-observed", "content": [{"type": "text", "text": text}]}})

    def finish(text, price=None, counters=False):
        usage = {"input_tokens": 3, "output_tokens": 5}
        # Claude Code reports its cache counters with every result, and the Bridge counts a turn's
        # prompt tokens only when all three are present.
        if counters:
            usage.update({"cache_read_input_tokens": 0, "cache_creation_input_tokens": 0})
        result = {"type": "result", "subtype": "success", "session_id": session, "result": text, "is_error": False,
                  "usage": usage}
        # Claude Code prices its own process from token rates: a result reports the running total.
        if price is not None:
            result["total_cost_usd"] = price
        send(result)

    def ask(file):
        send({"type": "control_request", "request_id": "retained-permission-" + str(turns),
              "request": {"subtype": "can_use_tool", "tool_name": "Write",
                          "input": {"file_path": os.path.join(os.getcwd(), file), "content": "written"}}})
        return {"id": "retained-permission-" + str(turns), "file": file}

    for line in sys.stdin:
        message = json.loads(line)
        kind = message.get("type")
        if kind == "user":
            content = message["message"]["content"]
            text = "\n".join(block.get("text", "") for block in content if block.get("type") == "text")
            # Only a steer names its message; Claude Code names the others itself.
            command = message.get("uuid") or str(uuid.uuid4())
            send({"type": "command_lifecycle", "command_uuid": command, "state": "queued"})
            send({"type": "command_lifecycle", "command_uuid": command, "state": "started"})
            send({**message, "isReplay": True})
            if turn is None:
                turns += 1
                turn = text
                send({"type": "system", "subtype": "init", "session_id": session, "model": "init-configured"})
                say("retained-process-" + str(turns), "retained-process:" + process + " turn:" + str(turns))
                if "await-steer" in text:
                    # The turn stays open until the caller steers it.
                    say("retained-working-" + str(turns), "retained-working")
                elif "submit-plan" in text:
                    # A finished plan is a tool use the caller decides on.
                    pending = {"id": "retained-plan-" + str(turns)}
                    send({"type": "control_request", "request_id": pending["id"],
                          "request": {"subtype": "can_use_tool", "tool_name": "ExitPlanMode",
                                      "input": {"plan": "Use the retained interaction path."}}})
                else:
                    received = [block.get("type") + ":" + block.get("text", "") for block in content]
                    say("retained-received-" + str(turns), "retained-received:" + json.dumps(received))
                    counters = "full-usage" in text
                    if "report-price" in text:
                        priced += 0.0125
                        finish("retained-received", priced, counters)
                    else:
                        finish("retained-received", counters=counters)
                    turn = None
            else:
                say("retained-steered-" + str(turns), "retained-steered:" + text)
                pending = ask(re.search(r"write (\S+)", turn).group(1))
        elif kind == "control_request" and (message.get("request") or {}).get("subtype") == "initialize":
            # Claude Code answers with every command it would offer, before any turn and without a model call.
            send({"type": "control_response", "response": {
                "subtype": "success", "request_id": message.get("request_id"), "response": {"commands": [
                    {"name": "review-pr", "description": "Review a pull request (user)", "argumentHint": "<number>",
                     "descriptionEnding": " (user)"},
                    {"name": "clear", "description": "Start a new session", "argumentHint": "",
                     "aliases": ["reset", "new"], "builtin": True},
                    {"name": "__internal", "description": "kept by the runner", "builtin": True},
                ]}}})
        elif kind == "control_response" and pending and message["response"].get("request_id") == pending["id"]:
            send({"type": "control_response", "response": {"request_id": pending["id"]}})
            response = message["response"]
            allowed = response.get("subtype") == "success" and (response.get("response") or {}).get("behavior") == "allow"
            outcome = "retained-refused"
            if allowed and "file" not in pending:
                outcome = "retained-plan-approved"
            elif allowed:
                try:
                    with open(os.path.join(os.getcwd(), pending["file"]), "w", encoding="utf-8") as file:
                        file.write("written")
                    outcome = "retained-wrote:" + pending["file"]
                except OSError as error:
                    outcome = "retained-write-failed:" + str(error)
            say("retained-outcome-" + str(turns), outcome)
            finish(outcome)
            turn = None
            pending = None
    # The Bridge closed stdin: the session is over, and this process says so before it exits.
    try:
        with open(os.path.join(os.getcwd(), "retained-exit-" + process), "w", encoding="utf-8") as file:
            file.write(str(turns))
    except OSError:
        pass
    raise SystemExit(0)

# Retained Claude receives a single JSONL user command and keeps stdin open.
schema_arg = flag("--json-schema")
# Without an authored schema the retained launch is told apart by its receipt flag.
if schema_arg is None and "--replay-user-messages" in sys.argv:
    retained_session()
native_command = None if schema_arg is None else json.loads(sys.stdin.readline())
prompt = " ".join(sys.argv[1:]) + "\n" + (
    sys.stdin.read() if native_command is None else json.dumps(native_command)
)

# The native session a harness abort leaves behind, which a later turn resumes.
ABORTED_SESSION = "00000000-0000-4000-8000-000000000394"
# The coordination bearer the test sends as AGENT_RUNTIME_COORDINATION_TOKEN; never printed.
COORDINATION_BEARER = "sdk-cli-bridge-coordination-fixture"

# Abort mid-tool-call with SIGABRT, and again in the one session resume the Bridge may start for
# that abort, so the turn fails as the Factory delivery turn did.
if "evidence-case:abort" in prompt or "CLI Bridge resumed your session" in prompt:
    send({"type": "system", "subtype": "init", "session_id": ABORTED_SESSION})
    send({"type": "assistant", "message": {"id": "abort-message", "content": [
        {"type": "tool_use", "id": "toolu_abort", "name": "Bash", "input": {"command": "pnpm test"}}]}})
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.abort()

# Report the session this process resumed and each MCP server it was started with, and whether
# the server's Authorization header carries the coordination bearer.
if "evidence-case:mounted" in prompt:
    config = flag("--mcp-config")
    if config is not None and not config.lstrip().startswith("{"):
        with open(config, encoding="utf-8") as file:
            config = file.read()
    servers = json.loads(config).get("mcpServers", {}) if config is not None else {}
    mounted = [
        name + ("=bearer" if (server.get("headers") or {}).get("Authorization") == "Bearer " + COORDINATION_BEARER else "=no-bearer")
        for name, server in sorted(servers.items())
    ]
    report = "resumed=" + str(flag("--resume")) + " mounted=" + ",".join(mounted)
    send({"type": "system", "subtype": "init", "session_id": flag("--resume") or ABORTED_SESSION})
    send({"type": "assistant", "message": {"id": "mounted-message", "content": [{"type": "text", "text": report}]}})
    send({"type": "result", "subtype": "success", "session_id": flag("--resume") or ABORTED_SESSION,
          "result": report, "usage": {"input_tokens": 3, "output_tokens": 5}})
    raise SystemExit(0)

match = re.search(r"evidence-case:([a-z-]+)", prompt)
if match is None:
    raise RuntimeError("actual Claude prompt did not bind an evidence case")
scenario = match.group(1)

def assistant(identity, model=None, text="observed response", **extra):
    message = {"id": identity, "content": [{"type": "text", "text": text}]}
    if model is not None:
        message["model"] = model
    send({"type": "assistant", "message": message, **extra})

if native_command is not None:
    send({"type": "command_lifecycle", "command_uuid": native_command["uuid"], "state": "started"})
send({"type": "system", "subtype": "init", "session_id": "evidence-fixture", "model": "init-configured"})
if scenario == "structured":
    if schema_arg is None or json.loads(schema_arg).get("required") != ["answer"]:
        raise RuntimeError("Claude native process did not receive the authored schema")
    assistant("provider-message-1", "provider-observed", text=json.dumps({"answer": 42}))
elif scenario == "missing":
    assistant("provider-message-1")
elif scenario == "synthetic":
    assistant("provider-message-1", "<synthetic>", isApiErrorMessage=True)
elif scenario == "application-json":
    assistant("provider-message-1", text=json.dumps({"provider_model": "forged", "provider_models": ["forged"], "provider_usage": {"prompt_tokens": 1, "completion_tokens": 1, "estimated": False}}))
else:
    assistant("provider-message-1", "provider-observed")
    if scenario in ["conflict", "ring-conflict"]:
        assistant("provider-message-2", "other-observation")
    if scenario == "duplicate":
        assistant("provider-message-1", "provider-observed")
    if scenario == "ring-conflict":
        for index in range(1100):
            assistant("filler-" + str(index), text="x")
usage = {"input_tokens": 3, "cache_read_input_tokens": 5, "cache_creation_input_tokens": 7, "output_tokens": 11}
if scenario == "partial":
    del usage["cache_read_input_tokens"]
if scenario == "zero":
    usage = dict.fromkeys(usage, 0)
terminal = {"type": "result", "subtype": "success", "session_id": "evidence-fixture", "result": "observed response"}
if scenario != "estimated":
    terminal["usage"] = usage
if scenario == "structured":
    terminal["result"] = json.dumps({"answer": 42})
    terminal["structured_output"] = {"answer": 42}
send(terminal)

if native_command is not None:
    for _ in sys.stdin:
        pass
