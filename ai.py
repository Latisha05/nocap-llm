"""ai "question"   |   type file.txt | ai "summarise this"   |   ai (chat)   |   ai status   |   ai ui (dashboard)"""
import json, os, subprocess, sys, threading, time, urllib.error, urllib.request, webbrowser

BASE = "http://127.0.0.1:8788/v1"
TASK = "QwenFreeGateway"
SYSTEM = ("Accuracy matters more than being helpful. If you are not sure something exists or is true, "
          "say so plainly instead of guessing. Point out false premises. Never invent names, numbers, "
          "quotes, sources, functions, flags or links. You have no live internet access, so say when a "
          "question needs current information. Be concise.")


def up():
    try:
        urllib.request.urlopen(BASE + "/models", timeout=3).close()
        return True
    except OSError:
        return False


def ensure_gateway():
    if up():
        return
    subprocess.run(["schtasks", "/run", "/tn", TASK], capture_output=True)
    for _ in range(40):
        if up():
            return
        time.sleep(0.25)
    sys.exit("The gateway did not start. See C:\\Users\\<you>\\.qwen-free\\gateway.log")


def ask(messages):
    req = urllib.request.Request(BASE + "/chat/completions",
        json.dumps({"model": "qwen-free", "stream": True,
                    "messages": [{"role": "system", "content": SYSTEM}] + messages}).encode(),
        {"Content-Type": "application/json"})
    answer = ""
    with urllib.request.urlopen(req, timeout=600) as r:
        model = r.headers["X-Model"]
        for line in r:
            if not line.startswith(b"data: {"):
                continue
            for choice in json.loads(line[6:]).get("choices", []):
                piece = choice.get("delta", {}).get("content") or ""
                if not answer:
                    piece = piece.lstrip()
                answer += piece
                print(piece, end="", flush=True)
    print()
    if "qwen" not in model.lower():
        print(f"[Qwen was unavailable, answered by {model}]", file=sys.stderr)
    if not answer:
        print("[empty reply, try again]", file=sys.stderr)
    return answer


def safe_ask(messages):
    try:
        return ask(messages)
    except urllib.error.HTTPError as e:
        print("Error:", json.load(e)["error"]["message"], file=sys.stderr)
    except OSError as e:
        print("Connection lost:", e, file=sys.stderr)


def read_pipe(wait):
    """Read piped text. With a wait limit, give up if nothing at all arrives in time,
    because some programs start us with an open pipe they never write to or close."""
    chunks, first, done = [], threading.Event(), threading.Event()

    def reader():
        try:
            while chunk := os.read(0, 65536):
                chunks.append(chunk)
                first.set()
        except OSError:
            pass
        first.set()
        done.set()

    threading.Thread(target=reader, daemon=True).start()
    if not first.wait(wait):
        print("[no piped text arrived, answering the question alone]", file=sys.stderr)
        return ""
    done.wait()
    return b"".join(chunks).decode("utf-8", "replace").strip()


def main():
    for s in (sys.stdin, sys.stdout, sys.stderr):
        s.reconfigure(encoding="utf-8", errors="replace")
    question = " ".join(sys.argv[1:])
    ensure_gateway()
    if question == "ui":
        webbrowser.open("http://127.0.0.1:8788/")
        return
    if question == "status":
        print("Gateway is running at", BASE)
        question = "Reply with exactly: OK"
    piped = "" if sys.stdin.isatty() else read_pipe(wait=5 if question else None)
    if question or piped:
        text = "\n\n".join(x for x in (question, piped) if x)
        sys.exit(0 if safe_ask([{"role": "user", "content": text}]) else 1)
    print("Chat with Qwen. Type exit to leave.")
    history = []
    while True:
        try:
            text = input("\nyou> ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if text.lower() in ("exit", "quit"):
            break
        if text:
            answer = safe_ask(history + [{"role": "user", "content": text}])
            if answer:
                history += [{"role": "user", "content": text}, {"role": "assistant", "content": answer}]


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
