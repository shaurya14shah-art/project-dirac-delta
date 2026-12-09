"""Checks that questions land on the right Wikipedia article.  python3 eval_knowledge.py"""
import time
from knowledge import search

CASES = [  # (question, exact correct title)
    ("what is a black hole", "Black hole"), ("who was napoleon", "Napoleon"),
    ("tell me about photosynthesis", "Photosynthesis"), ("explain gravity", "Gravity"),
    ("who invented the light bulb", "Incandescent light bulb|Light bulb"),
    ("explain quantam mechanics", "Quantum mechanics"), ("what is quantum physics", "Quantum mechanics|Quantum physics"),
    ("tell me about the moon", "Moon"), ("what is dna", "DNA|Deoxyribonucleic acid"),
    ("who was albert einstien", "Albert Einstein"), ("what is india", "India"),
    ("tell me about the roman empire", "Roman Empire"), ("what are volcanoes", "Volcano"),
    ("what is python programming language", "Python (programming language)"), ("mount everest", "Mount Everest"),
    ("what is the capital of japan", "Tokyo"), ("facts about mars", "Mars"),
    ("what is a computer", "Computer"), ("who was abraham lincoln", "Abraham Lincoln"),
    ("explain evolution", "Evolution"), ("what is artificial intelligence", "Artificial intelligence"),
    ("tell me about world war 2", "World War II"), ("what is the sun", "Sun"),
    ("what is an atom", "Atom"), ("who is elon musk", "Elon Musk"), ("what is a pyramid", "Pyramid"),
    ("tell me about dinosaurs", "Dinosaur"), ("what is electricity", "Electricity"),
    ("what is the internet", "Internet"), ("explain climate change", "Climate change"),
    ("what is a planet", "Planet"), ("tell me about shakespeare", "William Shakespeare"),
    ("what is machine learning", "Machine learning"), ("what is chemistry", "Chemistry"),
    ("what is the heart", "Heart"), ("who was gandhi", "Mahatma Gandhi"), ("what is a tsunami", "Tsunami"),
    ("explain photosyntesis", "Photosynthesis"), ("what is a neural network", "Neural network|Artificial neural network"),
    ("tell me about the eiffel tower", "Eiffel Tower"), ("what is a cat", "Cat"), ("what is water", "Water"),
    ("who was julius caesar", "Julius Caesar"), ("tell me about the amazon rainforest", "Amazon rainforest"),
    ("what is football", "Association football|Football"), ("what is the speed of light", "Speed of light"),
    ("explain democracy", "Democracy"), ("what is cancer", "Cancer"), ("tell me about paris", "Paris"),
    ("what is a virus", "Virus"),
]

ok, t0 = 0, time.time()
for q, want in CASES:
    hits = search(q)
    got = hits[0][1] if hits else "-"
    good = got in want.split("|")
    ok += good
    print(f"{'✓' if good else '✗'} {q:42} -> {got}")
print(f"\n{ok}/{len(CASES)} correct ({ok / len(CASES):.0%}), {(time.time() - t0) / len(CASES) * 1000:.0f} ms/query")
