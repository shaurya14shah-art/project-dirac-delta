"""Local AI agent — no API keys. Runs fully offline after setup.

A neural network (words + word pairs + character trigrams -> 2 hidden layers -> softmax)
learns to map what you type to an *intent*; the agent then answers or runs a tool.
Trained on CLINC150 + WebQuestions + emotion data + handwritten examples.

    python3 build_data.py       # (re)generate the training set (downloads datasets)
    python3 agent.py train      # learn from intents.json -> model.npz
    python3 agent.py chat       # talk to it (type 'teach' to add examples live)
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
try:
    import numpy as np
except ImportError:  # numpy lives in the project's own venv — re-launch with it
    venv_py = os.path.join(HERE, ".venv", "bin", "python")
    if os.path.exists(venv_py) and not os.environ.get("AGENT_REEXEC"):
        os.environ["AGENT_REEXEC"] = "1"
        os.execv(venv_py, [venv_py] + sys.argv)
    sys.exit("numpy missing — run: python3 -m venv .venv && .venv/bin/pip install numpy datasets")

import datetime, json, math, random, re

INTENTS, MODEL, MEMORY = (os.path.join(HERE, f) for f in ("intents.json", "model.npz", "memory.json"))
TEST_SET = os.path.join(HERE, "intents_test.json")
MATH_RE = re.compile(r"\b(?:add|multiply|subtract|divide)\s+-?\d|\d\s*(?:[+\-*/x^]|plus|minus|times|divided by|over)\s*\(?\s*-?\d")


def tokenize(text):
    return re.findall(r"[a-z']+|\d+|[+\-*/=]", text.lower())


def raw_features(text):
    """Words, word pairs and character trigrams — trigrams make typos ('helo') still match."""
    words = tokenize(text)
    feats = {"w:" + w for w in words} | {"b:" + a + "_" + b for a, b in zip(words, words[1:])}
    if words:
        feats |= {"first:" + words[0], "len:" + str(min(len(words), 8))}
    for w in words:
        w = f"<{w}>"
        feats |= {"c:" + w[i:i + 3] for i in range(len(w) - 2)}
    if any(t.isdigit() for t in words):
        feats.add("has_number")
    return feats


def encode(text, index):
    return [index[f] for f in raw_features(text) if f in index]


class Net:
    """Sparse input -> ReLU(H1) -> ReLU(H2) -> softmax. Trained with mini-batch Adam + dropout."""

    def __init__(self, n_in, h1, h2, n_out, seed=0):
        r = np.random.default_rng(seed)
        self.p = {"W1": r.normal(0, 0.05, (n_in, h1)), "b1": np.zeros(h1),
                  "W2": r.normal(0, (2 / h1) ** 0.5, (h1, h2)), "b2": np.zeros(h2),
                  "W3": r.normal(0, (2 / h2) ** 0.5, (h2, n_out)), "b3": np.zeros(n_out)}

    @staticmethod
    def _bag(batch):
        idx = np.concatenate([np.asarray(x, dtype=np.int64) for x in batch]) if batch else np.zeros(0, np.int64)
        seg = np.repeat(np.arange(len(batch)), [len(x) for x in batch])
        return idx, seg

    def forward(self, batch, drop=0.0, rng=None):
        p = self.p
        idx, seg = self._bag(batch)
        a1 = np.zeros((len(batch), p["b1"].size)); np.add.at(a1, seg, p["W1"][idx]); a1 += p["b1"]
        h1 = np.maximum(a1, 0)
        m1 = (rng.random(h1.shape) >= drop) / (1 - drop) if drop else 1.0
        h1d = h1 * m1
        h2 = np.maximum(h1d @ p["W2"] + p["b2"], 0)
        m2 = (rng.random(h2.shape) >= drop) / (1 - drop) if drop else 1.0
        h2d = h2 * m2
        z = h2d @ p["W3"] + p["b3"]
        z -= z.max(1, keepdims=True)
        prob = np.exp(z); prob /= prob.sum(1, keepdims=True)
        return prob, (idx, seg, h1, m1, h1d, h2, m2, h2d)

    def grads(self, batch, y, w, drop, rng):
        p = self.p
        prob, (idx, seg, h1, m1, h1d, h2, m2, h2d) = self.forward(batch, drop, rng)
        n = len(batch)
        loss = -(w * np.log(prob[np.arange(n), y] + 1e-12)).sum() / w.sum()
        dz = prob.copy(); dz[np.arange(n), y] -= 1; dz *= (w / w.sum())[:, None]
        g = {"W3": h2d.T @ dz, "b3": dz.sum(0)}
        dh2 = (dz @ p["W3"].T) * m2 * (h2 > 0)
        g["W2"], g["b2"] = h1d.T @ dh2, dh2.sum(0)
        dh1 = (dh2 @ p["W2"].T) * m1 * (h1 > 0)
        g["b1"] = dh1.sum(0)
        g["W1"] = (idx, dh1[seg])  # sparse gradient: only rows of active features
        return loss, g

    def predict(self, x):
        prob = self.forward([x])[0][0]
        return int(prob.argmax()), prob

    def save(self, path, **meta):
        np.savez_compressed(path, **self.p, meta=json.dumps(meta))

    @classmethod
    def load(cls, path):
        f = np.load(path)
        net = cls.__new__(cls)
        net.p = {k: f[k] for k in ("W1", "b1", "W2", "b2", "W3", "b3")}
        return net, json.loads(str(f["meta"]))


def fit(examples, n_tags, epochs=10, h1=256, h2=128, lr=3e-3, batch=64, drop=0.4, l2=1e-6, decay=0.85,
        log=None):
    """examples: [(text, label)]. Returns (net, features)."""
    counts = {}
    for t, _ in examples:
        for f in raw_features(t):
            counts[f] = counts.get(f, 0) + 1
    feats = sorted(f for f, c in counts.items() if c >= 2)
    index = {f: i for i, f in enumerate(feats)}
    X = [encode(t, index) for t, _ in examples]
    Y = np.array([y for _, y in examples])
    freq = np.bincount(Y, minlength=n_tags).astype(float)
    W = (freq.sum() / (n_tags * np.maximum(freq, 1))) ** 0.5  # balance tiny vs huge classes
    net, rng = Net(len(feats), h1, h2, n_tags), np.random.default_rng(0)
    m = {k: np.zeros_like(v) for k, v in net.p.items()}; v = {k: np.zeros_like(x) for k, x in net.p.items()}
    t = 0
    lr0 = lr
    for ep in range(1, epochs + 1):
        lr = lr0 * decay ** (ep - 1)  # take smaller steps as training settles
        order, total = rng.permutation(len(X)), 0.0
        for s in range(0, len(X), batch):
            b = order[s:s + batch]
            loss, g = net.grads([X[i] for i in b], Y[b], W[Y[b]], drop, rng)
            total += loss * len(b); t += 1
            for k in net.p:
                if k == "W1":
                    idx, rows = g["W1"]
                    gk = np.zeros_like(net.p["W1"]); np.add.at(gk, idx, rows)
                    touched = np.unique(idx)
                    gk = gk[touched] + l2 * net.p["W1"][touched]
                    m["W1"][touched] = 0.9 * m["W1"][touched] + 0.1 * gk
                    v["W1"][touched] = 0.999 * v["W1"][touched] + 0.001 * gk ** 2
                    net.p["W1"][touched] -= lr * (m["W1"][touched] / (1 - 0.9 ** t)) / (
                        np.sqrt(v["W1"][touched] / (1 - 0.999 ** t)) + 1e-8)
                else:
                    gk = g[k] + l2 * net.p[k]
                    m[k] = 0.9 * m[k] + 0.1 * gk; v[k] = 0.999 * v[k] + 0.001 * gk ** 2
                    net.p[k] -= lr * (m[k] / (1 - 0.9 ** t)) / (np.sqrt(v[k] / (1 - 0.999 ** t)) + 1e-8)
        if log:
            log(ep, total / len(X), net, index)
    return net, feats


def accuracy(net, index, examples):
    return sum(net.predict(encode(t, index))[0] == y for t, y in examples) / max(1, len(examples))


def train(quiet=False, **kw):
    data = json.load(open(INTENTS))["intents"]
    tags = [i["tag"] for i in data]
    examples = [(p, tags.index(i["tag"])) for i in data for p in i["patterns"]]
    test = []
    if os.path.exists(TEST_SET):  # sentences from the online datasets the model never trains on
        test = [(s, tags.index(t)) for t, ss in json.load(open(TEST_SET)).items() if t in tags for s in ss]
    log = None if quiet else (lambda ep, loss, net, index: print(
        f"epoch {ep:2d}  loss {loss:.4f}" + (f"  test-acc {accuracy(net, index, test):.1%}" if test else ""),
        flush=True))
    if not quiet:
        print(f"Training on {len(examples):,} examples, {len(tags)} intents; testing on {len(test):,} unseen")
    net, feats = fit(examples, len(tags), log=log, **kw)
    net.save(MODEL, features=feats, tags=tags)
    if not quiet and test:
        index = {f: i for i, f in enumerate(feats)}
        per = {}
        for t, y in test:
            per.setdefault(tags[y], []).append(net.predict(encode(t, index))[0] == y)
        worst = sorted((sum(v) / len(v), k) for k, v in per.items())[:6]
        print("weakest intents:", ", ".join(f"{k} {a:.0%}" for a, k in worst))
    print(f"Saved model -> {MODEL}  ({len(feats):,} features, {len(tags)} intents)")


# ---------------- tools the agent can use ----------------
JOKES = ["Why do programmers prefer dark mode? Because light attracts bugs.",
         "I told my computer I needed a break — it said 'No problem, I'll go to sleep.'",
         "Why was the math book sad? It had too many problems.",
         "There are 10 kinds of people: those who understand binary and those who don't.",
         "Why did the neural network break up? It found someone with better weights.",
         "I'd tell you a UDP joke, but you might not get it."]
FACTS = ["Honey never spoils — edible honey has been found in ancient Egyptian tombs.",
         "Octopuses have three hearts and blue blood.",
         "A day on Venus is longer than its year.",
         "Bananas are berries, but strawberries aren't.",
         "The Eiffel Tower grows about 15 cm taller in summer due to heat expansion.",
         "Your brain uses about 20% of your body's energy.",
         "Light from the Sun takes about 8 minutes 20 seconds to reach Earth.",
         "Sharks existed before trees."]


def load_mem():
    return json.load(open(MEMORY)) if os.path.exists(MEMORY) else []


def tool_calculator(text):
    try:
        from math_engine import solve_math
        ans = solve_math(text)
        if ans:
            return ans
    except ImportError:  # sympy missing: fall back to basic arithmetic below
        pass
    t = text.lower()
    m = re.search(r"\b(add|sum|multiply|subtract|divide)\s+(-?[\d.]+)\s+(?:and|by|from|with|to)\s+(-?[\d.]+)", t)
    if m:  # "multiply 4 and 5", "subtract 3 from 10"
        op, a, b = m.groups()
        t = {"add": f"{a}+{b}", "sum": f"{a}+{b}", "multiply": f"{a}*{b}", "divide": f"{a}/{b}",
             "subtract": f"{b}-{a}" if " from " in t else f"{a}-{b}"}[op]
    for word, sym in (("divided by", "/"), ("plus", "+"), ("minus", "-"), ("times", "*"), ("over", "/"),
                      ("^", "**")):
        t = t.replace(word, sym)
    t = re.sub(r"(?<=\d)\s*x\s*(?=\d)", "*", t)
    expr = "".join(re.findall(r"[\d.+\-*/() ]", t)).strip()
    if not re.search(r"\d", expr):
        return "Sure — give me an expression like '12 * 4'."
    try:
        val = eval(expr, {"__builtins__": {}}, {})  # only digits/operators reach here
        return f"{expr} = {round(val, 6) if isinstance(val, float) else val}"
    except ZeroDivisionError:
        return "Can't divide by zero!"
    except Exception:
        return "That expression didn't parse."


def tool_remember(text):
    note = re.sub(r"^(please )?(remember( that)?|note that|save a note|don't forget|keep in mind|store this|"
                  r"write down)[:,]?\s*", "", text.strip(), flags=re.I) or text
    json.dump(load_mem() + [note], open(MEMORY, "w"), indent=1)
    return note


def tool_forget(_):
    if os.path.exists(MEMORY):
        os.remove(MEMORY)
    return "Memory cleared."


from knowledge import answer as tool_knowledge


PROFILE = os.path.join(HERE, "profile.json")
STATE = {"last_reply": ""}


def profile(update=None):
    d = json.load(open(PROFILE)) if os.path.exists(PROFILE) else {"name": None, "lists": {}}
    if update:
        update(d); json.dump(d, open(PROFILE, "w"), indent=1)
    return d


def tool_spelling(text):
    words = re.findall(r"[a-zA-Z']+", text)
    skip = {"how", "do", "you", "spell", "spelled", "spelling", "is", "the", "of", "what", "whats", "what's", "can",
            "for", "me", "word", "please", "it", "out", "a", "i", "correct", "right", "way", "to"}
    target = [w for w in words if w.lower() not in skip]
    if not target:
        return "Which word should I spell?"
    w = target[-1]
    try:
        from knowledge import correct
        fixed = correct(w.lower())
    except Exception:
        fixed = w.lower()
    note = f" (you wrote '{w}')" if fixed != w.lower() else ""
    return f"{fixed}: " + "-".join(fixed.upper()) + note


UNITS = {  # unit -> (dimension, factor to base unit)
    "mm": ("len", 0.001), "millimeter": ("len", 0.001), "cm": ("len", 0.01), "centimeter": ("len", 0.01),
    "m": ("len", 1), "meter": ("len", 1), "metre": ("len", 1), "km": ("len", 1000), "kilometer": ("len", 1000),
    "in": ("len", 0.0254), "inch": ("len", 0.0254), "ft": ("len", 0.3048), "foot": ("len", 0.3048),
    "feet": ("len", 0.3048), "yard": ("len", 0.9144), "yd": ("len", 0.9144), "mile": ("len", 1609.344),
    "mi": ("len", 1609.344), "mg": ("mass", 1e-6), "g": ("mass", 0.001), "gram": ("mass", 0.001),
    "kg": ("mass", 1), "kilogram": ("mass", 1), "kilo": ("mass", 1), "lb": ("mass", 0.45359237),
    "pound": ("mass", 0.45359237), "oz": ("mass", 0.028349523), "ounce": ("mass", 0.028349523),
    "stone": ("mass", 6.35029318), "ton": ("mass", 1000), "ml": ("vol", 0.001), "milliliter": ("vol", 0.001),
    "l": ("vol", 1), "liter": ("vol", 1), "litre": ("vol", 1), "gallon": ("vol", 3.785411784),
    "cup": ("vol", 0.2365882365), "pint": ("vol", 0.473176473), "quart": ("vol", 0.946352946),
    "teaspoon": ("vol", 0.00492892), "tsp": ("vol", 0.00492892), "tablespoon": ("vol", 0.0147868),
    "tbsp": ("vol", 0.0147868), "second": ("time", 1), "sec": ("time", 1), "minute": ("time", 60),
    "min": ("time", 60), "hour": ("time", 3600), "hr": ("time", 3600), "day": ("time", 86400),
    "week": ("time", 604800), "year": ("time", 31557600), "mph": ("speed", 0.44704),
    "kph": ("speed", 1 / 3.6), "kmh": ("speed", 1 / 3.6),
    "c": ("temp", None), "celsius": ("temp", None), "f": ("temp", None), "fahrenheit": ("temp", None),
    "k": ("temp", None), "kelvin": ("temp", None),
}


def _unit(w):
    w = w.lower().strip(".")
    for cand in (w, w[:-1] if w.endswith("s") else w, w[:-2] if w.endswith("es") else w):
        if cand in UNITS:
            return cand
    return None


def tool_convert(text):
    t = text.lower().replace("°", " ").replace("degrees", "")
    nums = re.findall(r"-?\d+(?:\.\d+)?", t)
    units = [u for u in map(_unit, re.findall(r"[a-z]+", t)) if u]
    if len(units) > 2 and "in" in units:  # "30 c in fahrenheit": 'in' is a preposition, not inches
        units.remove("in")
    if len(units) < 2:
        return "Tell me what to convert, e.g. 'convert 5 km to miles' or '30 c in f'."
    # "how many cm in an inch" -> amount belongs to the second unit
    if not nums:
        nums, units = ["1"], [units[1], units[0]]
    elif re.search(r"how many \w+ (in|is|are)", t) and not re.match(r".*how many \w+ (in|is|are) " + nums[0], t):
        units = [units[1], units[0]]
    x, a, b = float(nums[0]), units[0], units[1]
    da, fa = UNITS[a]; db, fb = UNITS[b]
    if da != db:
        return f"I can't convert {a} to {b} — they measure different things."
    if da == "temp":
        to_c = {"c": lambda v: v, "celsius": lambda v: v, "f": lambda v: (v - 32) * 5 / 9,
                "fahrenheit": lambda v: (v - 32) * 5 / 9, "k": lambda v: v - 273.15, "kelvin": lambda v: v - 273.15}
        from_c = {"c": lambda v: v, "celsius": lambda v: v, "f": lambda v: v * 9 / 5 + 32,
                  "fahrenheit": lambda v: v * 9 / 5 + 32, "k": lambda v: v + 273.15, "kelvin": lambda v: v + 273.15}
        y = from_c[b](to_c[a](x))
    else:
        y = x * fa / fb
    return f"{x:g} {a} = {round(y, 4):g} {b}"


def _list_name(t):
    return "shopping" if re.search(r"shop|buy|grocer|store", t) else "todo"


def tool_list_add(text):
    t = text.lower()
    name = _list_name(t)
    item = re.sub(r"^(please |can you |could you )?(add|put|include|i need to buy|buy)\s+", "", t)
    item = re.sub(r"\s+(to|on|onto|in)\s+(my|the)\s+.*(list|todo|to do).*$", "", item)
    item = re.sub(r"\s*(add it|to (the|my) list)$", "", item).strip() or t
    profile(lambda d: d["lists"].setdefault(name, []).append(item))
    return f"Added '{item}' to your {name} list."


def tool_list_show(text):
    lists = profile()["lists"]
    t = text.lower()
    names = [_list_name(t)] if re.search(r"shop|buy|grocer|todo|to do|task", t) else list(lists)
    out = [f"{n} list: " + (", ".join(lists.get(n, [])) or "empty") for n in names]
    return "; ".join(out) or "Your lists are empty."


def tool_set_name(text):
    m = re.search(r"(?:call me|name is|i am|i'm|name to)\s+([a-zA-Z][\w\-]*)", text, re.I)
    if not m:
        return "What should I call you?"
    name = m.group(1).capitalize()
    profile(lambda d: d.update(name=name))
    return f"Nice to meet you, {name}! I'll remember that."


def tool_user_name(_):
    n = profile()["name"]
    return f"You're {n}!" if n else "You haven't told me your name yet — say 'call me ...'."


TOOLS = {
    "spelling": tool_spelling, "convert": tool_convert, "list_add": tool_list_add, "list_show": tool_list_show,
    "set_name": tool_set_name, "user_name": tool_user_name, "repeat": lambda _: STATE["last_reply"] or "I haven't said anything yet.",
    "knowledge": tool_knowledge,
    "time": lambda _: datetime.datetime.now().strftime("%H:%M"),
    "date": lambda _: datetime.datetime.now().strftime("%A, %d %B %Y"),
    "calculator": tool_calculator,
    "joke": lambda _: random.choice(JOKES),
    "fact": lambda _: random.choice(FACTS),
    "coin": lambda _: random.choice(["Heads", "Tails"]),
    "dice": lambda _: str(random.randint(1, 6)),
    "remember": tool_remember,
    "recall": lambda _: "; ".join(load_mem()) or "nothing yet",
    "forget": tool_forget,
}


class Agent:
    def __init__(self, threshold=0.45):
        self.net, meta = Net.load(MODEL)
        self.index = {f: n for n, f in enumerate(meta["features"])}
        self.tags, self.threshold = meta["tags"], threshold
        self.intents = {i["tag"]: i for i in json.load(open(INTENTS))["intents"]}

    def predict(self, text):
        if "math" in self.intents:  # hard rule: anything the math engine can solve is math
            try:
                from math_engine import looks_like_math, solve_math
                if looks_like_math(text) and solve_math(text, strict=True):
                    return "math", 1.0
            except ImportError:
                if MATH_RE.search(text.lower()):
                    return "math", 1.0
        best, p = self.net.predict(encode(text, self.index))
        p = p.tolist()
        tag = self.tags[best]
        # never save notes unless actually asked to
        if tag == "remember" and not re.search(r"\b(remember|note|save|forget|keep in mind|store|write down)\b",
                                               text, re.I):
            return tag, 0.0
        return tag, p[best]

    def respond(self, text):
        tag, conf = self.predict(text)
        if conf < self.threshold:
            return tag, conf, f"I'm not sure (best guess: {tag}). Type 'teach' to show me what you meant."
        intent = self.intents[tag]
        reply = random.choice(intent["responses"])
        if "tool" in intent:
            reply = reply.replace("{tool}", TOOLS[intent["tool"]](text))
        name = profile()["name"]
        if name and tag in ("greeting", "goodbye") and "{tool}" not in intent["responses"][0]:
            reply = reply.rstrip("!.") + f", {name}!"
        if tag != "repeat":
            STATE["last_reply"] = reply
        return tag, conf, reply


def teach(last_text):
    """Add a labelled example to intents.json (human-in-the-loop training)."""
    data = json.load(open(INTENTS))
    text = input(f"  sentence [{last_text}]: ").strip() or last_text
    if not text:
        print("  Nothing to teach — type a sentence first."); return
    tags = [i["tag"] for i in data["intents"]]
    print("  intents:", ", ".join(tags))
    tag = input("  correct intent (or a new name): ").strip()
    if not tag:
        return
    match = next((i for i in data["intents"] if i["tag"] == tag), None)
    if match is None:
        if input(f"  '{tag}' is a NEW intent — create it? [y/N] ").lower() != "y":
            return
        match = {"tag": tag, "patterns": [], "responses": [input("  reply for this new intent: ").strip()]}
        data["intents"].append(match)
    match["patterns"].append(text)
    json.dump(data, open(INTENTS, "w"), indent=1)
    print("  Saved. Retraining...")
    train(quiet=True)


def chat():
    if not os.path.exists(MODEL):
        sys.exit("No model yet — run:  python3 agent.py train")
    agent, last, debug = Agent(), "", False
    print("Agent ready. Commands: 'teach', 'debug'. Say 'bye' to leave.")
    while True:
        try:
            text = input("you> ").strip()
        except EOFError:
            break
        if not text:
            continue
        if text == "teach":
            teach(last); agent = Agent(); continue
        if text == "debug":
            debug = not debug; print(f"debug {'on' if debug else 'off'}"); continue
        tag, conf, reply = agent.respond(text)
        print(f"bot> {reply}" + (f"   [{tag} {conf:.0%}]" if debug else ""))
        last = text
        if tag == "goodbye" and conf >= agent.threshold:
            break


if __name__ == "__main__":
    {"train": train, "chat": chat}.get(sys.argv[1] if len(sys.argv) > 1 else "", lambda: print(__doc__))()
