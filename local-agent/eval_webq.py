"""Scores knowledge answers on real WebQuestions: is the gold answer in the bot's reply?
    .venv/bin/python eval_webq.py [N]"""
import sys
from datasets import load_dataset
from knowledge import answer, search

N = int(sys.argv[1]) if len(sys.argv) > 1 else 300
rows = load_dataset("Stanford/web_questions")["test"].select(range(N))
new = old = 0
for r in rows:
    q, gold = r["question"].rstrip("?"), [a.lower() for a in r["answers"]]
    reply = answer(q).lower()
    hits = search(q)
    baseline = (hits[0][1] + " " + hits[0][2]).lower() if hits else ""
    new += any(g in reply for g in gold)
    old += any(g in baseline for g in gold)
print(f"WebQuestions ({N} real questions) — answer found in reply: "
      f"first-paragraph only {old / N:.1%}  ->  with answer-sentence picking {new / N:.1%}")
