"""Offline math engine on SymPy: arithmetic, algebra, equations, calculus, number theory,
statistics, percentages, matrices, bases and word problems — with worked steps.

    from math_engine import solve_math
    solve_math("derivative of x^2 sin(x)")   # -> str, or None if it isn't math
"""
import re, signal
from contextlib import contextmanager

import sympy as sp
from sympy.parsing.sympy_parser import (parse_expr, standard_transformations,
                                        implicit_multiplication_application, convert_xor)

TRANSFORMS = standard_transformations + (implicit_multiplication_application, convert_xor)
FUNCS = {"sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "cot": sp.cot, "sec": sp.sec, "csc": sp.csc,
         "asin": sp.asin, "acos": sp.acos, "atan": sp.atan, "arcsin": sp.asin, "arccos": sp.acos,
         "arctan": sp.atan, "sinh": sp.sinh, "cosh": sp.cosh, "tanh": sp.tanh, "sqrt": sp.sqrt,
         "cbrt": sp.cbrt, "log": sp.log, "ln": sp.log, "exp": sp.exp, "abs": sp.Abs, "factorial": sp.factorial,
         "floor": sp.floor, "ceil": sp.ceiling, "ceiling": sp.ceiling, "pi": sp.pi, "e": sp.E, "E": sp.E,
         "i": sp.I, "oo": sp.oo, "inf": sp.oo, "infinity": sp.oo, "gamma": sp.gamma, "binomial": sp.binomial,
         "log10": lambda v: sp.log(v, 10), "log2": lambda v: sp.log(v, 2)}
VARS = {n: sp.Symbol(n) for n in "x y z t n a b c k m u v w theta".split()}
ALLOWED = set(FUNCS) | set(VARS)

WORD_NUM = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
            "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
            "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30,
            "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90}
SCALE = {"hundred": 100, "thousand": 1000, "million": 10 ** 6, "billion": 10 ** 9}


class MathError(Exception):
    pass


@contextmanager
def time_limit(sec=6):
    def boom(*_):
        raise MathError("that took too long to compute")
    old = signal.signal(signal.SIGALRM, boom)
    signal.alarm(sec)
    try:
        yield
    finally:
        signal.alarm(0); signal.signal(signal.SIGALRM, old)


# ---------------------------------------------------------------- text -> expression
def words_to_numbers(t):
    """'two hundred and fifty three' -> '253'."""
    toks, out, cur, total, active = re.findall(r"[a-z]+|[^a-z]+", t), [], 0, 0, False
    def flush():
        nonlocal cur, total, active
        if active:
            out.append(str(total + cur))
        cur = total = 0; active = False
    for i, tok in enumerate(toks):
        w = tok
        if w in WORD_NUM:
            cur += WORD_NUM[w]; active = True
        elif w in SCALE and active:
            if SCALE[w] == 100:
                cur *= 100
            else:
                total += cur * SCALE[w]; cur = 0
        elif w == "and" and active and i + 2 < len(toks) and toks[i + 2] in WORD_NUM:
            continue
        elif active and tok.strip() == "" and i + 1 < len(toks) and (toks[i + 1] in WORD_NUM or toks[i + 1] in SCALE
                                                                     or toks[i + 1] == "and"):
            continue
        elif active and tok == "-" and i + 1 < len(toks) and toks[i + 1] in WORD_NUM:
            continue
        else:
            flush(); out.append(tok)
    flush()
    return "".join(out)


def normalize(text):
    t = re.sub(r"(?<!\d)[?.!]+$|[?.]+$", "", text.lower().strip())
    t = t.replace("×", "*").replace("÷", "/").replace("−", "-").replace("√", "sqrt").replace("π", "pi")
    t = t.replace("²", "^2").replace("³", "^3").replace("∞", "oo")
    t = words_to_numbers(t)
    t = re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)                      # 1,000 -> 1000
    reps = [(r"\bmultiplied by\b", "*"), (r"\btimes\b", "*"), (r"\bdivided by\b", "/"), (r"\bover\b", "/"),
            (r"\bplus\b", "+"), (r"\bminus\b", "-"), (r"\bto the power of\b", "^"), (r"\bto the\b", "^"),
            (r"\braised to\b", "^"), (r"\bsquared\b", "^2"), (r"\bcubed\b", "^3"), (r"\bmod(ulo)?\b", "%"),
            (r"\bnegative\s+", "-"), (r"\bhalf of\b", "1/2*"), (r"\bdouble\b", "2*"), (r"\btriple\b", "3*"),
            (r"\bsquare root of\b", "sqrt "), (r"\bcube root of\b", "cbrt "), (r"\bsquare root\b", "sqrt"),
            (r"(?<=\d)\s*x\s*(?=\d)", "*"), (r"\bln\b", "log"), (r"(\d+)!", r"factorial(\1)"),
            (r"\bpercent\b", "%"), (r"\bdegrees?\b", "deg")]
    for a, b in reps:
        t = re.sub(a, b, t)
    return re.sub(r"\s+", " ", t).strip()


def parse(expr):
    """Safe parse: only numbers, operators and whitelisted names may reach SymPy."""
    expr = expr.strip().strip(",;:")
    expr = re.sub(r"(\d+(?:\.\d+)?)\s*deg\b", r"(\1*pi/180)", expr)
    for name in re.findall(r"[a-zA-Z_]+", expr):
        if name not in ALLOWED:
            raise MathError(f"I don't know what '{name}' means in math")
    if re.search(r"[^\w\s+\-*/^().,%=<>!]", expr) or "__" in expr or not expr:
        raise MathError("I couldn't read that expression")
    expr = re.sub(r"(?<=[\w)])\s*%\s*(?=[\w(])", " mod_ ", expr)    # a % b -> Mod
    expr = expr.replace("mod_", "%")
    try:
        return parse_expr(expr, local_dict={**FUNCS, **VARS}, transformations=TRANSFORMS, evaluate=True)
    except Exception:
        raise MathError(f"I couldn't parse '{expr}'")


def fmt(v):
    """Pretty result: exact form, plus a decimal when that adds information."""
    if isinstance(v, (list, tuple, set)):
        return ", ".join(fmt(x) for x in v)
    v = sp.nsimplify(v, rational=False) if isinstance(v, float) else v
    s = str(v).replace("**", "^").replace("sqrt", "√").replace("I", "i").replace("pi", "π")
    s = re.sub(r"√\((\d+|[a-z])\)", r"√\1", s)                  # √(2) -> √2
    s = re.sub(r"(\d)\*(?=[√πi]\b|[√π])", r"\1", s)              # 5*√2 -> 5√2, 9*π -> 9π, 2*i -> 2i
    try:
        if v.is_number and not v.is_Integer and v.is_finite:
            d = sp.N(v, 12)
            ds = (f"{float(d):.10g}" if d.is_real else str(d).replace("I", "i").replace("*", ""))
            if ds != s:
                return f"{s} ≈ {ds}" if not v.is_Float else ds
    except Exception:
        pass
    return s


def numbers(t):
    return [sp.Rational(x) if "." not in x else sp.Float(x) for x in re.findall(r"-?\d+(?:\.\d+)?", t)]


def free_var(e):
    syms = sorted(e.free_symbols, key=lambda s: (s.name != "x", s.name))
    return syms[0] if syms else VARS["x"]


# ---------------------------------------------------------------- handlers
def h_percent(t):
    m = re.search(r"(-?[\d.]+)\s*%\s*of\s*(-?[\d.]+)", t)
    if m:
        p, n = map(sp.Rational, m.groups())
        return f"{fmt(p)}% of {fmt(n)} = {fmt(p)}/100 × {fmt(n)} = **{fmt(p * n / 100)}**"
    m = re.search(r"what %\s*(?:is|of)?\s*(-?[\d.]+)\s*(?:is\s*)?of\s*(-?[\d.]+)", t) or \
        re.search(r"(-?[\d.]+)\s*is what %\s*of\s*(-?[\d.]+)", t)
    if m:
        a, b = map(sp.Rational, m.groups())
        return f"{fmt(a)} / {fmt(b)} × 100 = **{fmt(a / b * 100)}%**"
    m = re.search(r"(increase|decrease|raise|reduce|discount)\w*\s*(-?[\d.]+)\s*by\s*(-?[\d.]+)\s*%", t)
    if m:
        op, a, p = m.group(1), sp.Rational(m.group(2)), sp.Rational(m.group(3))
        sign = 1 if op in ("increase", "raise") else -1
        r = a * (1 + sign * p / 100)
        return f"{fmt(a)} × (1 {'+' if sign > 0 else '−'} {fmt(p)}/100) = **{fmt(r)}**"
    m = re.search(r"%\s*(change|increase|decrease|difference)\s*from\s*(-?[\d.]+)\s*to\s*(-?[\d.]+)", t)
    if m:
        a, b = sp.Rational(m.group(2)), sp.Rational(m.group(3))
        return f"({fmt(b)} − {fmt(a)}) / {fmt(a)} × 100 = **{fmt((b - a) / a * 100)}%**"


def h_solve(t):
    if "=" not in t and not re.match(r"(solve|find|roots? of|zeros? of)\b", t):
        return None
    body = re.sub(r"^(please )?(solve|find the roots of|find roots of|roots of|zeros of|find)\s*(for \w+\s*)?:?\s*", "", t)
    body = re.sub(r"\s*,?\s*(for|solve for)\s+([a-z])\s*$", "", body)
    eqs = [e for e in re.split(r"\s*(?:,|;|\band\b)\s*", body) if e.strip()]
    if not eqs:
        return None
    parsed = []
    for e in eqs:
        if "=" in e:
            l, r = e.split("=", 1)
            parsed.append(sp.Eq(parse(l), parse(r)))
        else:
            parsed.append(sp.Eq(parse(e), 0))
    syms = sorted(set().union(*(p.free_symbols for p in parsed)), key=lambda s: s.name)
    if not syms:
        ok = all(bool(p) for p in parsed)
        return f"That statement is **{'true' if ok else 'false'}**."
    with time_limit():
        sol = sp.solve(parsed, syms, dict=True)
    steps = []
    if len(parsed) == 1 and len(syms) == 1:
        expr = sp.expand(parsed[0].lhs - parsed[0].rhs)
        steps.append(f"Rearrange: {fmt(expr)} = 0")
        poly = sp.Poly(expr, syms[0]) if expr.is_polynomial(syms[0]) else None
        if poly is not None and poly.degree() == 2:
            a, b, c = poly.all_coeffs()
            steps.append(f"Quadratic with a={fmt(a)}, b={fmt(b)}, c={fmt(c)}; discriminant b²−4ac = {fmt(b**2 - 4*a*c)}")
        fac = sp.factor(expr)
        if fac != expr and poly is not None:
            steps.append(f"Factor: {fmt(fac)} = 0")
    if not sol:
        return "\n".join(steps + ["**No solution.**"])
    lines = []
    for s in sol:
        lines.append(", ".join(f"{k} = {fmt(v)}" for k, v in s.items()))
    return "\n".join(steps + ["**" + "   or   ".join(lines) + "**"])


def h_derivative(t):
    m = re.search(r"(?:(second|third|2nd|3rd)\s+)?(?:derivative of|differentiate|d/d([a-z]) (?:of )?)\s*(.+?)"
                  r"(?:\s+(?:with respect to|wrt)\s+([a-z]))?(?:\s+at\s+([a-z])\s*=\s*(-?[\w./]+))?$", t)
    if not m:
        return None
    order = {"second": 2, "2nd": 2, "third": 3, "3rd": 3}.get(m.group(1) or "", 1)
    f = parse(m.group(3))
    var = sp.Symbol(m.group(4) or m.group(2) or free_var(f).name)
    with time_limit():
        raw = sp.diff(f, var, order)
        d = min((sp.expand(raw), sp.simplify(raw), raw), key=lambda e: len(str(e)) * (0.8 if e == sp.expand(raw) else 1))
    name = {1: "f'", 2: "f''", 3: "f'''"}[order]
    out = f"f({var}) = {fmt(f)}\n{name}({var}) = **{fmt(d)}**"
    if m.group(6):
        val = d.subs(sp.Symbol(m.group(5)), parse(m.group(6)))
        out += f"\nAt {m.group(5)} = {m.group(6)}: **{fmt(sp.simplify(val))}**"
    return out


def h_integral(t):
    m = re.search(r"(?:integrate|integral of|antiderivative of|∫)\s*(.+?)(?:\s+d([a-z]))?"
                  r"(?:\s+(?:from|between)\s+(-?[\w./^]+)\s+(?:to|and)\s+(-?[\w./^]+))?$", t)
    if not m:
        return None
    f = parse(m.group(1))
    var = sp.Symbol(m.group(2)) if m.group(2) else free_var(f)
    with time_limit(10):
        F = sp.integrate(f, var)
        if m.group(3):
            a, b = parse(m.group(3)), parse(m.group(4))
            val = sp.simplify(sp.integrate(f, (var, a, b)))
            return (f"Antiderivative: F({var}) = {fmt(F)}\n"
                    f"F({fmt(b)}) − F({fmt(a)}) = **{fmt(val)}**")
    if F.has(sp.Integral):
        return "I couldn't find a closed form for that integral."
    return f"∫ {fmt(f)} d{var} = **{fmt(F)} + C**"


def h_limit(t):
    m = re.search(r"limit (?:of )?(.+?)\s+as\s+([a-z])\s*(?:->|→|approaches|goes to|tends to)\s*(-?[\w./]+)"
                  r"(?:\s*(?:from the )?(left|right|\+|-))?$", t)
    if not m:
        return None
    f, var, a = parse(m.group(1)), sp.Symbol(m.group(2)), parse(m.group(3))
    d = {"left": "-", "-": "-", "right": "+", "+": "+"}.get(m.group(4) or "", "+-")
    with time_limit():
        L = sp.limit(f, var, a, d)
    return f"lim {var}→{fmt(a)} of {fmt(f)} = **{fmt(L)}**"


def h_algebra(t):
    m = re.match(r"(simplify|expand|factor|factorise|factorize)\s+(.+)$", t)
    if not m:
        return None
    op, body = m.groups()
    e = parse(body)
    if op.startswith("factor") and e.is_Integer:
        return h_number(f"prime factors of {e}")
    with time_limit():
        r = {"simplify": sp.simplify, "expand": sp.expand}.get(op, sp.factor)(e)
    return f"{op.capitalize()}: {fmt(e)} → **{fmt(r)}**"


def h_number(t):
    nums = [int(x) for x in re.findall(r"-?\d+", t)]
    if not nums:
        return None
    n = nums[0]
    m = re.search(r"(\d+)(?:st|nd|rd|th) prime", t)
    if m:
        return f"The {m.group(1)}th prime is **{sp.prime(int(m.group(1)))}**."
    if re.search(r"\bis\b.*\bprime\b", t):
        if n < 2:
            return f"**No**, {n} is not prime (primes start at 2)."
        if sp.isprime(n):
            return f"**Yes**, {n} is prime."
        f = sp.factorint(n)
        return f"**No**, {n} = " + " × ".join(f"{p}^{e}" if e > 1 else str(p) for p, e in f.items())
    if re.search(r"prime factor|factori[sz]|factors of", t):
        if re.search(r"\ball factors|divisors|factors of\b", t) and "prime" not in t:
            return f"Divisors of {n}: **{', '.join(map(str, sp.divisors(n)))}**"
        f = sp.factorint(n)
        return f"{n} = **" + " × ".join(f"{p}^{e}" if e > 1 else str(p) for p, e in f.items()) + "**"
    if re.search(r"next prime", t):
        return f"The next prime after {n} is **{sp.nextprime(n)}**."
    m = re.search(r"(\d+)(?:st|nd|rd|th) prime", t)
    if m:
        return f"The {m.group(1)}th prime is **{sp.prime(int(m.group(1)))}**."
    if re.search(r"primes? (below|under|less than|up to)", t):
        ps = list(sp.primerange(2, n + 1 if "up to" in t else n))
        return f"{len(ps)} primes: **{', '.join(map(str, ps[:100]))}**" + (" …" if len(ps) > 100 else "")
    if re.search(r"\b(gcd|gcf|hcf|greatest common)", t) and len(nums) >= 2:
        return f"GCD({', '.join(map(str, nums))}) = **{sp.gcd_list(nums)}**"
    if re.search(r"\b(lcm|least common|lowest common)", t) and len(nums) >= 2:
        return f"LCM({', '.join(map(str, nums))}) = **{sp.lcm_list(nums)}**"
    m = re.search(r"(\d+)\s*(choose|c)\s*(\d+)", t) or re.search(r"combinations of (\d+)\s*(choose|from|taken)?\D+(\d+)", t)
    if m:
        a, b = int(m.group(1)), int(m.group(3))
        return f"C({a}, {b}) = {a}! / ({b}!·{a - b}!) = **{sp.binomial(a, b)}**"
    m = re.search(r"(\d+)\s*(permute|p)\s*(\d+)|permutations of (\d+)\D+(\d+)", t)
    if m:
        a, b = (int(m.group(1)), int(m.group(3))) if m.group(1) else (int(m.group(4)), int(m.group(5)))
        return f"P({a}, {b}) = {a}! / {a - b}! = **{sp.ff(a, b)}**"
    if re.search(r"factorial", t) and "(" not in t:
        return f"{n}! = **{sp.factorial(n)}**"
    if re.search(r"fibonacci", t):
        return f"Fibonacci #{n} = **{sp.fibonacci(n)}**"
    m = re.search(r"(-?\d+)\s*(?:in|to)\s*(binary|hex|hexadecimal|octal)", t)
    if m:
        v, base = int(m.group(1)), m.group(2)
        return f"{v} in {base} = **{ {'binary': bin, 'octal': oct}.get(base, hex)(v) }**"
    m = re.search(r"\b(0b[01]+|0x[0-9a-f]+|0o[0-7]+)\b", t)
    if m and re.search(r"decimal|to dec|in dec|value", t):
        return f"{m.group(1)} = **{int(m.group(1), 0)}**"
    if re.search(r"\b(even|odd)\b", t) and re.search(r"\bis\b", t):
        return f"{n} is **{'even' if n % 2 == 0 else 'odd'}**."
    if re.search(r"perfect square", t):
        r = sp.sqrt(n)
        return f"**{'Yes' if r.is_Integer else 'No'}**, √{n} = {fmt(r)}"
    return None


def h_stats(t):
    m = re.search(r"\b(mean|average|median|mode|range|variance|standard deviation|std|stdev|sum|product|"
                  r"max|maximum|min|minimum)\b(?: of)?\s*(.+)$", t)
    if not m:
        return None
    vals = numbers(m.group(2))
    if len(vals) < 2:
        return None
    op = m.group(1)
    n = len(vals)
    mean = sum(vals) / n
    s = sorted(vals)
    if op in ("mean", "average"):
        return f"({' + '.join(map(fmt, vals))}) / {n} = **{fmt(mean)}**"
    if op == "median":
        med = s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2
        return f"Sorted: {', '.join(map(fmt, s))} → median **{fmt(med)}**"
    if op == "mode":
        cnt = {v: vals.count(v) for v in vals}; top = max(cnt.values())
        return f"Mode: **{', '.join(fmt(v) for v, c in cnt.items() if c == top)}** (appears {top}×)"
    if op == "range":
        return f"{fmt(s[-1])} − {fmt(s[0])} = **{fmt(s[-1] - s[0])}**"
    if op in ("variance", "standard deviation", "std", "stdev"):
        var = sum((v - mean) ** 2 for v in vals) / n
        svar = sum((v - mean) ** 2 for v in vals) / (n - 1)
        if op == "variance":
            return f"Population variance **{fmt(var)}**  (sample: {fmt(svar)})"
        return f"Population SD **{fmt(sp.sqrt(var))}**  (sample SD: {fmt(sp.sqrt(svar))})"
    if op == "sum":
        return f"Sum = **{fmt(sum(vals))}**"
    if op == "product":
        return f"Product = **{fmt(sp.prod(vals))}**"
    if op in ("max", "maximum"):
        return f"Max = **{fmt(s[-1])}**"
    return f"Min = **{fmt(s[0])}**"


def h_matrix(t):
    m = re.search(r"(determinant|inverse|transpose|rank|eigenvalues?|det)\s*(?:of)?\s*(\[\[.+\]\])", t)
    if not m:
        return None
    rows = re.findall(r"\[([^\[\]]+)\]", m.group(2))
    M = sp.Matrix([[parse(x) for x in r.split(",")] for r in rows])
    op = m.group(1)
    with time_limit():
        if op in ("determinant", "det"):
            return f"det = **{fmt(M.det())}**"
        if op == "inverse":
            return f"Inverse = **{fmt(M.inv().tolist())}**" if M.det() != 0 else "That matrix is singular (det = 0) — no inverse."
        if op == "transpose":
            return f"Transpose = **{M.T.tolist()}**"
        if op == "rank":
            return f"Rank = **{M.rank()}**"
        return "Eigenvalues: **" + ", ".join(f"{fmt(k)} (×{v})" for k, v in M.eigenvals().items()) + "**"


def h_word_problem(t):
    """A few common word-problem shapes."""
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:km|miles?|m)\b.*?\bin\s*(\d+(?:\.\d+)?)\s*(hours?|minutes?|h|min)", t)
    if m and re.search(r"speed|how fast|average speed|velocity", t):
        d, tm, unit = float(m.group(1)), float(m.group(2)), m.group(3)
        hrs = tm / 60 if unit.startswith("m") else tm
        return f"speed = distance / time = {d:g} / {hrs:g} h = **{d / hrs:g} per hour**"
    m = re.search(r"\$?(\d+(?:\.\d+)?)\s*(?:dollars|\$)?.*?(\d+(?:\.\d+)?)\s*%\s*(?:simple |compound |annual |yearly )?(?:interest|rate).*?(\d+)\s*years?", t)
    if m and "compound" in t:
        P, r, n = float(m.group(1)), float(m.group(2)) / 100, int(m.group(3))
        return f"A = P(1+r)^n = {P:g} × (1+{r:g})^{n} = **{P * (1 + r) ** n:,.2f}**"
    if m and "interest" in t:
        P, r, n = float(m.group(1)), float(m.group(2)) / 100, int(m.group(3))
        return f"Simple interest = P·r·n = {P:g} × {r:g} × {n} = **{P * r * n:,.2f}** (total {P * (1 + r * n):,.2f})"
    m = re.search(r"area of (?:a )?circle.*?(radius|diameter|r|d)\s*(?:of|=|is)?\s*(\d+(?:\.\d+)?)", t)
    if m:
        r = sp.Rational(m.group(2)) / (2 if m.group(1).startswith("d") else 1)
        return f"A = πr² = π × {fmt(r)}² = **{fmt(sp.pi * r ** 2)}**"
    m = re.search(r"(circumference|perimeter) of (?:a )?circle.*?(radius|diameter|r|d)\s*(?:of|=|is)?\s*(\d+(?:\.\d+)?)", t)
    if m:
        r = sp.Rational(m.group(3)) / (2 if m.group(2).startswith("d") else 1)
        return f"C = 2πr = **{fmt(2 * sp.pi * r)}**"
    m = re.search(r"hypotenuse.*?(\d+(?:\.\d+)?)\D+(\d+(?:\.\d+)?)", t)
    if m:
        a, b = sp.Rational(m.group(1)), sp.Rational(m.group(2))
        return f"c = √(a² + b²) = √({fmt(a ** 2)} + {fmt(b ** 2)}) = **{fmt(sp.sqrt(a ** 2 + b ** 2))}**"
    m = re.search(r"area of (?:a )?(rectangle|triangle|square)\D*(\d+(?:\.\d+)?)(?:\D+(\d+(?:\.\d+)?))?", t)
    if m:
        shape, a = m.group(1), sp.Rational(m.group(2))
        b = sp.Rational(m.group(3)) if m.group(3) else a
        val = {"rectangle": a * b, "square": a * a, "triangle": a * b / 2}[shape]
        return f"Area of {shape} = **{fmt(val)}**"
    return None


def h_evaluate(t):
    body = re.sub(r"^(what is|what's|whats|calculate|compute|evaluate|work out|how much is|solve|find|"
                  r"what does|tell me|can you (calculate|compute|work out|tell me))\s+", "", t)
    body = re.sub(r"\s*(equal|equals|come to|make)\s*$", "", body).strip()
    body = re.sub(r"^(the value of|value of)\s+", "", body)
    # drop chatty lead-in words ("hey", "so", "the", "whats") until the math starts
    toks = body.split(" ")
    while toks and re.fullmatch(r"[a-z']+", toks[0]) and toks[0] not in ALLOWED:
        toks.pop(0)
    body = " ".join(toks)
    if not re.search(r"\d|\bpi\b|\be\b|sqrt|sin|cos|tan|log", body):
        return None
    e = parse(body)
    with time_limit():
        if e.free_symbols:
            s = sp.simplify(e)
            return f"{fmt(e)} simplifies to **{fmt(s)}**" if s != e else f"**{fmt(e)}** (that has variables — try 'solve ... = ...')"
        v = sp.simplify(e)
    return f"{fmt(e)} = **{fmt(v)}**" if fmt(e) != fmt(v) else f"**{fmt(v)}**"


HANDLERS = [h_percent, h_matrix, h_derivative, h_integral, h_limit, h_algebra, h_word_problem, h_stats,
            h_number, h_solve, h_evaluate]
MATH_HINT = re.compile(
    r"\d\s*[-+*/^%=x×÷]\s*\(?\s*-?\d|\b(solve|derivative|differentiate|integrate|integral|antiderivative|limit|"
    r"simplify|expand|factori[sz]e|factor|prime|gcd|gcf|hcf|lcm|factorial|choose|square root|cube root|sqrt|"
    r"percent|mean|median|mode|variance|standard deviation|determinant|matrix|eigenvalues?|binary|hexadecimal|"
    r"fibonacci|hypotenuse|circumference|interest|area|perimeter|circle|triangle|rectangle|speed|average|squared|cubed|power of|times|plus|minus|divided|multiply|"
    r"sin|cos|tan|log|ln)\b|%|=|\d!|√|\^|d/d[a-z]")


def looks_like_math(text):
    t = normalize(text)
    return bool(MATH_HINT.search(t)) and bool(re.search(r"\d|\b[xyz]\b|\[\[|\bpi\b", t))


def solve_math(text, strict=False):
    """Returns an answer string, or None when no handler recognises the request.
    strict=True also returns None for "couldn't parse" errors (used to decide whether text is math)."""
    t = normalize(text)
    for h in HANDLERS:
        try:
            r = h(t)
        except MathError as e:
            return None if strict else f"Hmm — {e}."
        except (ZeroDivisionError, sp.SympifyError, TypeError, ValueError, NotImplementedError,
                AttributeError, IndexError, RecursionError) as e:
            if h is h_evaluate:
                return None if strict else "I couldn't work that one out — try writing it like '2*(3+4)' or 'solve x^2 = 9'."
            continue
        if r:
            return r.replace("**", "")
    return None
