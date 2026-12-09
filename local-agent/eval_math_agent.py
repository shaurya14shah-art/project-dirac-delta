"""Harder, unseen math exam run through the FULL agent (routing + engine).  .venv/bin/python eval_math_agent.py"""
from agent import Agent

EXAM = [
    ("hey whats 37 times 43", "1591"), ("can you calculate 2 to the power of 16", "65536"),
    ("what is seven hundred eighty two minus three hundred ninety nine", "383"),
    ("how much is 1/3 + 1/6", "1/2"), ("what's 0.1 + 0.2", "0.3"), ("what is 12 squared", "144"),
    ("whats the square root of 2", "√2"), ("tan(pi/4)", "1"), ("what is 9! / 7!", "72"),
    ("solve for x: 5x - 7 = 3x + 9", "x = 8"), ("solve x^2 + 2x + 5 = 0", "-1 - 2i"),
    ("solve 2x + y = 7, x - y = -1", "x = 2"), ("solve x/4 + 3 = 5", "x = 8"),
    ("find the derivative of 3x^4 - 2x + 1", "12*x^3 - 2"), ("derivative of sin(x)cos(x)", "cos(2*x)"),
    ("d/dx x e^x", "x*exp(x) + exp(x)"), ("differentiate sqrt(x)", "1/(2√x)"),
    ("integrate 3x^2 + 2x", "x^3 + x^2 + C"), ("integrate x*e^x", "(x - 1)*exp(x) + C"),
    ("integrate 1/(1+x^2) from 0 to 1", "π/4"), ("integral of x from 1 to 5", "12"),
    ("limit of (x^2 - 4)/(x - 2) as x approaches 2", "4"), ("limit of (1 - cos(x))/x^2 as x -> 0", "1/2"),
    ("factor x^2 + 5x + 6", "(x + 2)*(x + 3)"), ("expand (a + b)^2", "a^2 + 2*a*b + b^2"),
    ("simplify (x^2 + 2x + 1)/(x + 1)", "x + 1"), ("is 7919 prime", "Yes"), ("is 1 prime", "No"),
    ("is 561 a prime number", "3 × 11 × 17"), ("prime factorization of 84", "2^2 × 3 × 7"),
    ("greatest common divisor of 84 and 126", "42"), ("what's the lcm of 12 and 18", "36"),
    ("how many ways to choose 2 from 5 i.e. 5 choose 2", "10"), ("what is 20% of 150", "30"),
    ("what percent is 45 of 60", "75%"), ("increase 50 by 10%", "55"),
    ("average of 10, 20, 30, 40", "25"), ("median of 3, 9, 1, 7, 5", "5"), ("variance of 1, 2, 3, 4, 5", "2"),
    ("determinant of [[2,1],[1,3]]", "5"), ("100 in binary", "0b1100100"), ("is 64 a perfect square", "Yes"),
    ("area of a circle with diameter 10", "25π"), ("hypotenuse with legs 5 and 12", "13"),
    ("500 dollars at 4% simple interest for 3 years", "60.00"), ("what is 15 mod 4", "3"),
    ("log2(256)", "8"), ("what is e to the power of 0", "1"), ("1e3 + 1", "1001"),
    ("solve x^2 - 4 = 0", "x = -2"),
]

bot, ok, fails = Agent(), 0, []
for q, want in EXAM:
    tag, conf, reply = bot.respond(q)
    good = want in reply and tag == "math"
    ok += good
    if not good:
        fails.append((q, want, tag, reply.replace("\n", " | ")))
for q, want, tag, r in fails:
    print(f"✗ {q!r} [{tag}]\n    want {want!r}\n    got  {r[:160]}")
print(f"\n{ok}/{len(EXAM)} correct ({ok / len(EXAM):.0%})")
