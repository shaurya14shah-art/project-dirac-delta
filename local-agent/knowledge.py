"""Offline Wikipedia search: typo correction + candidate retrieval + title-aware re-ranking."""
import difflib, json, math, os, re, sqlite3
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, "knowledge.db")
VOCAB = os.path.join(HERE, "vocab.json")

QUESTION_RE = re.compile(
    r"^(please |can you |could you |do you know )?(tell me (more )?about|what do you know about|"
    r"what (is|are|was|were)( the| a| an)? (meaning|definition) of|"
    r"what('s| is| are| was| were)|who('s| is| was| were| are)|where('s| is| was| are)|when (is|was|did)|"
    r"define|explain|describe|search( for)?|look up|information (on|about)|facts about|history of|wiki|"
    r"what do you mean by|meaning of)\s+", re.I)
STOP = set("a an the of in on at to for is are was were be by and or with about from as do does did "
           "it its this that what who whom where when why how which me you your my please tell explain "
           "describe define know".split())
STUB_RE = re.compile(r"^(This article is about|.{0,60} (may|can) (refer|mean) to)", re.I)

_vocab = None


def vocab():
    """Word -> frequency over all titles + summaries (built once, cached to vocab.json)."""
    global _vocab
    if _vocab is None:
        if os.path.exists(VOCAB):
            _vocab = json.load(open(VOCAB))
        else:
            c = Counter()
            con = sqlite3.connect(DB)
            for title, summary in con.execute("SELECT title, summary FROM articles"):
                c.update(re.findall(r"[a-z]{3,}", (title + " " + summary).lower()))
            con.close()
            _vocab = {w: n for w, n in c.items() if n >= 3}
            json.dump(_vocab, open(VOCAB, "w"))
    return _vocab


def correct(word):
    """Fix a misspelled word using the most frequent close match in the vocabulary."""
    v = vocab()
    if len(word) < 4 or word in v or not word.isalpha():
        return word
    pool = [w for w in v if w[0] == word[0] and abs(len(w) - len(word)) <= 2]
    close = difflib.get_close_matches(word, pool, n=5, cutoff=0.78)
    return max(close, key=v.get) if close else word


def extract_topic(text):
    t = text.strip().rstrip("?!. ")
    for _ in range(2):  # "can you tell me about what is X"
        t = QUESTION_RE.sub("", t).strip()
    return re.sub(r"^(the|a|an)\s+", "", t, flags=re.I)


ROMAN = {str(i): r for i, r in enumerate("i ii iii iv v vi vii viii ix x".split(), 1)}
REDIRECT_RE = re.compile(r"\bsee ([A-Z][\w' ,\-]+?)\.?$")


def stem(w):
    """Crude plural -> singular: volcanoes -> volcano, planets -> planet."""
    if len(w) > 4 and w.endswith("oes"):
        return w[:-2]
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    return w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w


def norm(s):
    return " ".join(re.findall(r"\w+", s.lower()))


def score(title, summary, length, words, phrases):
    """Higher = better. Exact titles win; main articles beat songs/bands/movies of the same name."""
    full = norm(title)                                 # "python programming language"
    base = norm(re.sub(r"\s*\(.*\)$", "", title))      # "python"
    twords = set(full.split())
    tstems = {stem(t) for t in twords}
    in_title = sum(stem(w) in tstems for w in words) / len(words)
    in_summary = sum(w in summary.lower() for w in words) / len(words)
    s = 0.0
    exact = [c for p, c in phrases.items() if full == p]
    near = [c for p, c in phrases.items() if base == p or " ".join(map(stem, base.split())) == " ".join(map(stem, p.split()))]
    if exact:
        s += 40 + 60 * max(exact)                      # title == (part of) the question; longer part = better
    elif near:
        s += 20 + 40 * max(near)
    elif any(p in base for p, c in phrases.items() if c == 1):
        s += 45                                        # "light bulb" in "Incandescent light bulb"
    s += 25 * in_title + 10 * in_summary
    s -= 4 * len({stem(t) for t in base.split()} - {stem(w) for w in words})
    if "(" in title and not exact:
        s -= 15                                        # "Heart (band)" < "Heart"
    s += 10 * math.log10(max(length, 10))              # long article = main topic
    if STUB_RE.search(summary) or len(summary) < 60:
        s -= 50
    return s


def _query(con, q, limit=40):
    return con.execute("SELECT title, summary, length FROM articles WHERE articles MATCH ? "
                       "ORDER BY bm25(articles, 10.0, 1.0) LIMIT ?", (q, limit)).fetchall()


def search(text, k=1):
    """Returns [(score, title, summary)] best first."""
    if not os.path.exists(DB):
        return []
    topic = extract_topic(text) or text
    raw = [correct(w) for w in re.findall(r"[a-z0-9]+", topic.lower())]
    words = [w for w in raw if w not in STOP] or raw
    if not words:
        return []
    variants = [words, [ROMAN.get(w, w) for w in words]]          # "world war 2" -> "world war ii"
    phrases = {p: 1.0 for p in (" ".join(raw), " ".join(words), " ".join(ROMAN.get(w, w) for w in raw),
                                " ".join(ROMAN.get(w, w) for w in words))}
    # every 1-4 word chunk could be the entity: "population of [india]", "[world war ii] end"
    alts = lambda w: {w, ROMAN.get(w, w), stem(w)} | ({w[:-1]} if w.endswith("an") and len(w) > 5 else set())
    for n in range(min(5, len(raw)), 0, -1):
        for i in range(len(raw) - n + 1):
            seg = raw[i:i + n]
            if seg[0] in STOP or seg[-1] in STOP:
                continue
            cov = sum(w not in STOP for w in seg) / len(words)
            chunk = [sorted(alts(w)) for w in seg]
            for combo in ([c[0] for c in chunk], [c[-1] for c in chunk], [ROMAN.get(w, w) for w in seg],
                          [w[:-1] if w.endswith("an") and len(w) > 5 else w for w in seg]):
                phrases.setdefault(" ".join(combo), cov)
    con = sqlite3.connect(DB)
    try:
        cands = {}
        for p in set(phrases) | {" ".join(stem(w) for w in words)}:
            # exact title, e.g. "Moon", "Heart", "Python (programming language)"
            for t, s, n in con.execute(
                    "SELECT title, summary, length FROM articles WHERE articles MATCH ? AND "
                    "(lower(title) = ? OR lower(title) LIKE ?)", ('title:"' + p + '"', p, p + " (%")):
                cands[t] = (s, n)
        for ws in variants:
            for q in ['title:"' + " ".join(ws) + '"',
                      " AND ".join(f'title:"{w}"' for w in ws),
                      " AND ".join(f'"{w}"' for w in ws),
                      " OR ".join(f'"{w}"' for w in ws)]:
                for t, s, n in _query(con, q, 200 if q.startswith("title") else 40):
                    cands[t] = (s, n)
        ranked = sorted(((score(t, s, n, words, phrases), t, s) for t, (s, n) in cands.items()), reverse=True)
        # stub that says "see Tokyo" -> follow it
        if ranked and STUB_RE.search(ranked[0][2]):
            m = REDIRECT_RE.search(ranked[0][2])
            if m:
                row = con.execute("SELECT title, summary FROM articles WHERE articles MATCH ? AND title = ?",
                                  ('title:"' + norm(m.group(1)) + '"', m.group(1))).fetchone()
                if row:
                    ranked.insert(0, (1000.0, row[0], row[1]))  # followed redirect: certain
    finally:
        con.close()
    return ranked[:k]


SENT_RE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"(])")
MONTHS = "january february march april may june july august september october november december".split()


FOCUS_STOP = set("many much far does have has had did can could would should will people thing things "
                 "called name named mean means".split())


def qtype(text):
    t = text.lower()
    for k, pat in (("count", r"^how (many|much)"), ("when", r"^(when|what year|what date)|\bwhat year\b"),
                   ("who", r"^who\b"), ("where", r"^where\b|\bwhat (country|city|state)\b"),
                   ("why", r"^why\b"), ("how", r"^how\b")):
        if re.search(pat, t):
            return k
    return "what"


def root(w):
    """invented -> invent, population -> populat, legs -> leg (prefix used for startswith matching)."""
    w = stem(w)
    for suf in ("ing", "ion", "ed", "er", "or", "es", "ly"):
        if w.endswith(suf) and len(w) - len(suf) >= 4:
            return w[:-len(suf)]
    return w


def body_of(title):
    con = sqlite3.connect(DB)
    try:
        row = con.execute("SELECT body FROM articles WHERE articles MATCH ? AND title = ?",
                          ('title:"' + norm(title) + '"', title)).fetchone()
    finally:
        con.close()
    return row[0] if row else ""


def best_sentence(text, titles):
    """Pick the sentence (from the top articles) that best answers the specific question."""
    q = [correct(w) for w in re.findall(r"[a-z0-9]+", text.lower())]
    kind = qtype(text)
    best = (0.0, None, None)
    if titles and titles[0][1] >= 1000:
        titles = [(t, 0.0) for t, _ in titles]
    v, total = vocab(), 2.5e7
    idf = lambda w: math.log(total / (v.get(w, 0) + v.get(stem(w), 0) + 50))
    for rank, (title, art_score) in enumerate(titles):
        tw = {stem(w) for w in norm(title).split()}
        focus = {root(w): idf(w) for w in q if w not in STOP and w not in FOCUS_STOP
                 and stem(w) not in tw and len(w) > 2}
        if not focus:
            continue
        fsum = sum(focus.values())
        for sent in SENT_RE.split(body_of(title))[:80]:
            sw = re.findall(r"[a-z0-9]+", sent.lower())
            hit = sum(wt for key, wt in focus.items() if any(x.startswith(key) for x in sw))
            if not hit:
                continue
            exact = sum(idf(w) for w in q if w in sw and w not in STOP and root(w) in focus)
            sc = 3.0 * hit / fsum + 1.0 * exact / fsum + 0.5 * len({stem(w) for w in sw} & tw) / max(1, len(tw))
            if kind == "when" and re.search(r"\b(1\d{3}|20\d{2})\b|" + "|".join(MONTHS), sent.lower()):
                sc += 1.5
            if kind == "count" and re.search(r"\b\d[\d,.]*\b|\b(two|three|four|five|six|seven|eight|nine|ten|"
                                             r"hundred|thousand|million|billion)\b", sent.lower()):
                sc += 1.5
            if kind == "who" and re.search(r"\b(by|was|is) [A-Z][a-z]+( [a-z]{1,3})? [A-Z][a-z]+", sent):
                sc += 1.0
            if kind == "where" and re.search(r"\b(in|at|near|from) [A-Z]", sent):
                sc += 1.0
            sc += 0.03 * (art_score - titles[0][1]) - 0.002 * max(0, len(sent) - 250)
            if sc > best[0]:
                best = (sc, title, sent.strip())
    return best if best[0] >= 2.0 else None


def answer(text):
    if not os.path.exists(DB):
        return "I have no knowledge base yet — run: .venv/bin/python build_knowledge.py"
    hits = search(text, k=4)
    if not hits or hits[0][0] < 40:
        alt = ", ".join(h[1] for h in hits) if hits else "nothing close"
        return f"I'm not confident I found the right article. Closest: {alt}. Try rephrasing the topic."
    s, title, summary = hits[0]
    close = [h[1] for h in hits[1:] if s - h[0] < 5 and not STUB_RE.search(h[2])]   # near-tie = ambiguous
    specific = best_sentence(text, [(h[1], h[0]) for h in hits[:4] if h[0] > 40 and h[0] > s - 60])
    if specific:
        _, t2, sent = specific
        lead = SENT_RE.split(summary)[0]
        return f"💡 {sent}\n   📖 {t2}" + (f" — {lead}" if t2 == title and lead not in sent else "")
    if close and s < 1000:
        return f"'{extract_topic(text)}' could mean: " + ", ".join([title] + close) + ". Which one?"
    return f"📖 {title}: " + summary.split("\n\n")[0].strip()
