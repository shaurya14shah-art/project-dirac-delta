"""Math exam for the bot: each problem must produce the expected answer text.  .venv/bin/python eval_math.py"""
import time
from math_engine import solve_math

EXAM = [  # (question, text that must appear in the answer)
    ("2+2", "4"), ("what is 15 times 4", "60"), ("twelve times seven", "84"), ("what's 2^10", "1024"),
    ("(3+4)*(5-2)", "21"), ("100 divided by 8", "25/2"), ("17 mod 5", "2"), ("negative 5 plus 12", "7"),
    ("two hundred and fifty plus forty five", "295"), ("1,000,000 / 4", "250000"), ("3.5 * 2.4", "8.4"),
    ("square root of 144", "12"), ("cube root of 27", "3"), ("sqrt(50)", "5√2"), ("5!", "120"),
    ("10 factorial", "3628800"), ("sin(pi/6)", "1/2"), ("cos(60 degrees)", "1/2"), ("log(e^3)", "3"),
    ("log10(1000)", "3"), ("e^(i*pi)", "-1"), ("what is 15% of 80", "12"), ("what percent is 30 of 120", "25%"),
    ("increase 200 by 15%", "230"), ("decrease 80 by 25%", "60"), ("percent change from 50 to 65", "30%"),
    ("solve 2x + 3 = 11", "x = 4"), ("solve x^2 - 5x + 6 = 0", "x = 2"), ("solve x^2 = -4", "2i"),
    ("solve 3(x - 2) = 2x + 5", "x = 11"), ("solve x + y = 10 and x - y = 2", "x = 6"),
    ("solve x^3 - 6x^2 + 11x - 6 = 0", "x = 3"), ("find the roots of x^2 - 2", "√2"),
    ("solve 2^x = 32", "x = 5"), ("derivative of x^3", "3*x^2"), ("derivative of x^2 sin(x)", "x^2*cos(x)"),
    ("differentiate e^(2x)", "2*exp(2*x)"), ("derivative of ln(x)", "1/x"),
    ("second derivative of x^4", "12*x^2"), ("derivative of x^3 at x = 2", "12"),
    ("integrate x^2", "x^3/3 + C"), ("integral of cos(x)", "sin(x) + C"), ("integrate 1/x", "log(x) + C"),
    ("integrate x^2 from 0 to 3", "9"), ("integrate sin(x) from 0 to pi", "2"),
    ("integral of e^x from 0 to 1", "-1 + E"), ("limit of sin(x)/x as x -> 0", "1"),
    ("limit of (1 + 1/n)^n as n -> oo", "E"), ("limit of 1/x as x -> 0 from the right", "oo"),
    ("expand (x+1)^3", "x^3 + 3*x^2 + 3*x + 1"), ("factor x^2 - 9", "(x - 3)*(x + 3)"),
    ("simplify (x^2 - 1)/(x - 1)", "x + 1"), ("simplify sin(x)^2 + cos(x)^2", "1"),
    ("is 97 prime", "Yes"), ("is 91 prime", "7 × 13"), ("prime factors of 360", "2^3 × 3^2 × 5"),
    ("factor 1001", "7 × 11 × 13"), ("gcd of 48 and 180", "12"), ("lcm of 4, 6 and 10", "60"),
    ("10 choose 3", "120"), ("next prime after 100", "101"), ("what is the 100th prime", "541"),
    ("fibonacci 20", "6765"), ("255 in binary", "0b11111111"), ("255 in hex", "0xff"),
    ("mean of 2, 4, 6, 8, 10", "6"), ("median of 7, 1, 3, 9", "5"), ("mode of 1, 2, 2, 3, 2, 4", "2"),
    ("standard deviation of 2, 4, 4, 4, 5, 5, 7, 9", "2"), ("determinant of [[1,2],[3,4]]", "-2"),
    ("inverse of [[2,0],[0,4]]", "1/4"), ("eigenvalues of [[2,0],[0,3]]", "3"),
    ("area of a circle with radius 3", "9π"), ("hypotenuse of a triangle with sides 3 and 4", "5"),
    ("area of a triangle with base 10 and height 6", "30"),
    ("1000 dollars at 5% interest compounded for 10 years", "1,628.89"),
    ("a car travels 150 km in 2 hours what is its average speed", "75"),
]

ok, t0, fails = 0, time.time(), []
for q, want in EXAM:
    a = solve_math(q) or "(no answer)"
    good = want in a
    ok += good
    if not good:
        fails.append((q, want, a.replace("\n", " | ")))
for q, want, a in fails:
    print(f"✗ {q!r}\n    want {want!r}\n    got  {a[:150]}")
print(f"\n{ok}/{len(EXAM)} correct ({ok / len(EXAM):.0%}), {(time.time() - t0) / len(EXAM) * 1000:.0f} ms/problem")
