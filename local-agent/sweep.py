"""Trains several configurations and reports held-out accuracy.  .venv/bin/python sweep.py"""
import json, time
from agent import INTENTS, TEST_SET, fit, accuracy, encode

data = json.load(open(INTENTS))["intents"]
tags = [i["tag"] for i in data]
ex = [(p, tags.index(i["tag"])) for i in data for p in i["patterns"]]
test = [(s, tags.index(t)) for t, ss in json.load(open(TEST_SET)).items() for s in ss]
CONFIGS = [dict(epochs=10, h1=256, h2=128, drop=0.3), dict(epochs=10, h1=512, h2=256, drop=0.4),
           dict(epochs=14, h1=256, h2=128, drop=0.5, decay=0.8), dict(epochs=8, h1=384, h2=192, drop=0.3, lr=5e-3)]
for cfg in CONFIGS:
    t0 = time.time()
    net, feats = fit(ex, len(tags), **cfg)
    idx = {f: i for i, f in enumerate(feats)}
    print(f"{accuracy(net, idx, test):.2%}  {time.time() - t0:4.0f}s  {cfg}", flush=True)
