"""Downloads Simple English Wikipedia and builds an offline search index (knowledge.db).

    .venv/bin/python build_knowledge.py      # one-time, needs the `datasets` package
"""
import os, re, sqlite3, sys
from datasets import load_dataset

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, "knowledge.db")
CONFIG = sys.argv[1] if len(sys.argv) > 1 else "20231101.simple"


def summarize(text, max_chars=600):
    """First real paragraph, cut at a sentence boundary."""
    para = next((p.strip() for p in text.split("\n") if len(p.strip()) > 40), text.strip())
    if len(para) <= max_chars:
        return para
    cut = para[:max_chars]
    end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
    return cut[:end + 1] if end > 100 else cut + "…"


def clean_body(text, max_chars=6000):
    """Article prose (no headings/lists/references) for answer-sentence extraction."""
    keep = []
    for line in text.split("\n"):
        line = line.strip()
        if len(line) < 40 or line.lower().startswith(("references", "other websites", "related pages")):
            continue
        keep.append(line)
        if sum(map(len, keep)) > max_chars:
            break
    return " ".join(keep)[:max_chars]


def main():
    ds = load_dataset("wikimedia/wikipedia", CONFIG, split="train")
    print(f"Loaded {len(ds):,} articles; indexing...")
    if os.path.exists(DB):
        os.remove(DB)
    con = sqlite3.connect(DB)
    con.execute("CREATE VIRTUAL TABLE articles USING fts5(title, summary, length UNINDEXED, body UNINDEXED, tokenize='porter unicode61')")
    skip = re.compile(r"^(List of|Lists of)|\(disambiguation\)$")
    batch, n = [], 0
    for row in ds:
        if skip.search(row["title"]) or len(row["text"]) < 80:
            continue
        batch.append((row["title"], summarize(row["text"]), len(row["text"]), clean_body(row["text"])))
        if len(batch) == 5000:
            con.executemany("INSERT INTO articles VALUES (?, ?, ?, ?)", batch); n += len(batch); batch = []
            print(f"  {n:,}", end="\r")
    con.executemany("INSERT INTO articles VALUES (?, ?, ?, ?)", batch); n += len(batch)
    con.execute("INSERT INTO articles(articles) VALUES ('optimize')")
    con.commit()
    print(f"Indexed {n:,} articles -> {DB} ({os.path.getsize(DB) / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()
