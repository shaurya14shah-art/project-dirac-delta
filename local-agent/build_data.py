"""Generates a large intents.json from templates.  python3 build_data.py"""
import itertools, json, os, random, re

random.seed(7)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "intents.json")


def expand(templates, **slots):
    """'hi {name}' + name=['bot','there'] -> every combination."""
    out = []
    for t in templates:
        keys = [k for k in slots if "{" + k + "}" in t]
        for combo in itertools.product(*(slots[k] for k in keys)):
            out.append(t.format(**dict(zip(keys, combo))))
    return out


NUMS = ["2", "7", "12", "45", "100", "3.5", "9", "64", "18", "250"]
OPS = ["+", "-", "*", "/", "plus", "minus", "times", "divided by", "x"]
math_exprs = [f"{a} {o} {b}" for a, o, b in random.sample(list(itertools.product(NUMS, OPS, NUMS)), 40)]

INTENTS = [
    ("greeting", ["hi", "hello", "hey", "hiya", "howdy", "yo", "sup", "what's up", "wassup", "good morning",
                  "good afternoon", "good evening", "hey there", "hello there", "hi bot", "hey buddy", "greetings",
                  "morning", "evening", "hola", "heyy", "helo", "hii", "hello friend", "hi there how are things",
                  "hello i am shaurya", "hi my name is alex", "hey it's me", "anyone there", "is anyone here"],
     ["Hello! How can I help?", "Hey! What do you need?", "Hi there!"], None),
    ("how_are_you", ["how is life", "how is everything with you", "how are things going for you", "how's it hanging", "you holding up ok", "how is your day going", "how are you holding up", "is everything alright with you", "how are you today", "how you doing", "how's your day going", "are you doing ok",
                     "how is it going bot", "how are u", "how have you been lately", "hru", "how are you", "how are you doing", "how's it going", "how do you feel", "you ok",
                     "are you alright", "how have you been", "how's your day", "how r u", "hows life",
                     "what's new with you", "how are things", "you doing good", "how's everything"],
     ["I'm running smoothly, thanks for asking! How about you?", "All good on my side. You?"], None),
    ("user_good", ["life is great", "things are going well", "i feel happy today", "i had a great day", "everything is fine", "i am doing great", "feeling fantastic", "i'm good", "i am fine", "doing well", "great thanks", "not bad", "pretty good", "i'm great",
                   "all good", "fine thanks", "i'm okay", "awesome", "feeling good today"],
     ["Glad to hear it!", "Nice! What can I do for you?"], None),
    ("user_bad", ["i am angry", "i am furious", "i feel scared", "i am worried", "i feel sick", "life is hard", "i had a horrible day", "i am so frustrated", "i feel hopeless", "i'm sad", "i feel bad", "not great", "i'm tired", "bad day", "i'm stressed", "feeling down",
                  "i'm bored", "i'm upset", "terrible day", "i feel awful", "i'm lonely", "everything sucks"],
     ["Sorry to hear that. Want to talk about it, or should I tell you a joke?",
      "That sounds rough. I'm here if you want to chat."], None),
    ("goodbye", ["i'm heading out", "logging off", "gotta run", "time for me to leave", "i'll be going now", "until next time", "night night", "that's it for today", "i must go", "see you around", "bye", "goodbye", "see you", "see ya", "later", "cya", "quit", "exit", "i'm done", "good night",
                 "talk later", "gotta go", "i have to go", "bye bye", "catch you later", "peace out", "farewell",
                 "that's all", "stop", "end chat", "ttyl", "see you tomorrow"],
     ["Goodbye!", "See you later!", "Bye! Come back anytime."], None),
    ("thanks", ["that is kind of you", "much obliged", "thanks so much for that", "really appreciate the help", "you helped a lot", "thanks", "thank you", "thx", "ty", "cheers", "appreciate it", "thanks a lot", "thank you so much",
                "many thanks", "that helped", "nice one thanks", "great help", "you're the best", "awesome thanks",
                "perfect thank you"],
     ["Happy to help!", "Anytime!", "You're welcome!"], None),
    ("identity", ["who are you", "what are you", "what's your name", "are you a bot", "are you human",
                  "are you real", "are you an ai", "tell me about yourself", "introduce yourself", "who made you",
                  "who created you", "what is your purpose", "do you have a name", "are you chatgpt",
                  "are you a robot", "are you alive"],
     ["I'm a tiny local AI agent built in pure Python and trained on your own machine — no API keys."], None),
    ("capabilities", ["what are your abilities", "what are you capable of", "what can you help me with", "what kinds of things can you do", "what skills do you have", "what is your skill set", "what can you do", "help", "what do you do", "show commands", "how do i use you",
                      "what are your features", "list your skills", "what can i ask you", "help me", "options",
                      "menu", "what are you able to do", "how can you help me"],
     ["I can: chat, do serious math (algebra, equations, calculus, primes, stats, matrices — e.g. 'solve x^2-5x+6=0', 'integrate x sin(x)'), tell the time and date, flip a coin, roll dice, tell jokes, answer questions from Wikipedia (e.g. 'what is a black hole'), "
      "give facts, remember notes and recall them. Type 'teach' to train me on something new."], None),
    ("time", ["what time is it", "tell me the time", "current time", "time now", "time please", "what's the time",
              "do you know the time", "give me the time", "clock", "what hour is it", "time?", "whats the time rn"],
     ["It's {tool}."], "time"),
    ("date", ["what's the date", "today's date", "what day is it", "what is today", "date please",
              "which day is today", "what's today's date", "what month is it", "what year is it", "date?",
              "tell me the date", "day of the week"],
     ["Today is {tool}."], "date"),
    ("math", math_exprs + expand(["{v} {e}"], v=["calculate", "what is", "what's", "compute", "solve", "work out",
                                                 "how much is", "evaluate"], e=random.sample(math_exprs, 8))
     + ["do some math", "can you calculate something", "math question", "help me with arithmetic"],
     ["{tool}"], "calculator"),
    ("joke", ["tell me a joke", "joke", "make me laugh", "say something funny", "another joke", "know any jokes",
              "be funny", "i need a laugh", "tell a joke please", "got a joke", "funny please", "cheer me up"],
     ["{tool}"], "joke"),
    ("fact", ["tell me a fact", "fun fact", "random fact", "teach me something", "tell me something interesting",
              "did you know", "give me a fact", "something cool", "interesting fact please", "learn something new"],
     ["{tool}"], "fact"),
    ("coin", ["flip a coin", "coin toss", "heads or tails", "toss a coin", "flip coin", "coin flip please"],
     ["{tool}!"], "coin"),
    ("dice", ["roll a dice", "roll a die", "roll dice", "throw a dice", "random number", "pick a number",
              "give me a random number", "roll d6"],
     ["You rolled a {tool}."], "dice"),
    ("remember", expand(["{v} {n}"], v=["remember", "remember that", "note that", "save a note", "don't forget",
                                         "keep in mind", "store this", "write down"],
                        n=["my name is sam", "i like pizza", "the meeting is friday", "my dog is rex",
                           "exam on monday", "buy milk", "my pin is 1234", "the code is 9876",
                           "my car is in spot 12", "mom's birthday is may 3", "i owe tom 20 dollars",
                           "the password hint is blue"]),
     ["Got it, I'll remember: {tool}"], "remember"),
    ("recall", ["what did i tell you", "what do you remember", "show my notes", "recall my notes", "list notes",
                "read my notes", "what's in your memory", "my notes", "what did i ask you to remember",
                "do you remember anything", "show memory", "what do you know about me"],
     ["Here's what I remember: {tool}"], "recall"),
    ("forget", ["forget all my notes", "delete everything you remember", "erase all notes", "remove my notes",
                "clear everything you know about me", "forget everything", "clear my notes", "delete notes", "wipe memory", "erase memory",
                "clear memory", "reset notes", "forget my notes"],
     ["{tool}"], "forget"),
    ("compliment", ["you are so clever", "wow you're good", "impressive", "you're brilliant", "great answer",
                    "that was perfect", "you rock", "you're a genius", "nice bot", "good answer", "you're smart", "good bot", "you're cool", "nice job", "well done", "you're awesome",
                    "i like you", "you're helpful", "great job", "love you bot", "you're amazing", "smart bot"],
     ["Aw, thanks! You trained me well.", "Thank you! 😊"], None),
    ("insult", ["you are so bad", "that's wrong", "useless bot", "you're terrible", "what a dumb answer",
                "you're an idiot", "this bot sucks", "garbage", "you're trash", "that answer is wrong", "you're stupid", "bad bot", "you suck", "you're useless", "dumb bot", "you're shit", "idiot",
                "this is trash", "you're dumb", "worst bot ever", "you're broken", "you are wrong"],
     ["Sorry! Type 'teach' and show me the right answer — I learn from it.",
      "Fair. Teach me with 'teach' and I'll do better."], None),
    ("yes", ["yes", "yeah", "yep", "sure", "ok", "okay", "of course", "definitely", "absolutely", "yup", "alright",
             "sounds good"],
     ["Great!", "Okay!"], None),
    ("no", ["no", "nope", "nah", "not really", "no thanks", "never", "negative", "don't", "no way"],
     ["Okay, no problem.", "Alright."], None),
    ("knowledge", expand(["{q} {t}"], q=["what is", "what is a", "what are", "who is", "who was", "tell me about",
                                         "explain", "what do you know about", "define", "search", "look up",
                                         "information on", "wiki", "describe", "where is", "what was"],
                         t=["a black hole", "napoleon", "photosynthesis", "the moon", "python programming",
                            "albert einstein", "india", "dna", "the roman empire", "volcanoes"])
     + ["who invented the telephone", "when did world war 2 start", "how do airplanes fly",
        "why is the sky blue", "how does the heart work", "what's the capital of france", "history of rome",
        "facts about mars", "einstein", "quantum physics", "mount everest", "what's gravity"],
     ["{tool}"], "knowledge"),
    ("weather", ["what's the weather", "is it raining", "weather today", "will it rain", "how hot is it",
                 "temperature outside", "weather forecast", "is it sunny", "is it cold outside"],
     ["I run fully offline, so I can't check the weather — try looking outside! ☀️"], None),
]

EXTRA = [  # skills added with the online datasets
    ("spelling", ["how do you spell necessary", "spell rhythm", "how is restaurant spelled", "spell it out",
                  "what's the spelling of definitely", "can you spell separate for me"],
     ["{tool}"], "spelling"),
    ("convert", ["convert 5 km to miles", "how many pounds is 3 kg", "10 celsius in fahrenheit",
                 "how many cm in an inch", "convert 100 f to c", "2 miles in km", "how many feet is 3 meters"],
     ["{tool}"], "convert"),
    ("list_add", ["add milk to my shopping list", "put eggs on the list", "add call mom to my todo list",
                  "i need to buy bread add it", "add finish homework to my to do list"],
     ["{tool}"], "list_add"),
    ("list_show", ["what's on my shopping list", "show my todo list", "read my to do list", "what do i need to buy",
                   "list my tasks"],
     ["{tool}"], "list_show"),
    ("user_name", ["what's my name", "do you know my name", "who am i", "say my name"], ["{tool}"], "user_name"),
    ("change_user_name", ["call me alex", "my name is sam", "you can call me shaurya", "i want you to call me boss",
                          "please call me jo"], ["{tool}"], "set_name"),
    ("repeat", ["repeat that", "say that again", "what did you say", "come again", "pardon"], ["{tool}"], "repeat"),
    ("hobbies", ["what are your hobbies", "what do you do for fun", "do you have hobbies"],
     ["I like reading Wikipedia — all 233,896 articles of it.", "Answering your questions, mostly!"], None),
    ("origin", ["where are you from", "where do you live", "where were you made"],
     ["I live in a folder called local-agent on your Mac."], None),
    ("age", ["how old are you", "what's your age", "when were you born"],
     ["I was trained very recently — I'm basically a newborn."], None),
    ("pets", ["do you have pets", "do you have a dog", "any pets"], ["No pets — they'd chew the cables."], None),
    ("boss", ["who do you work for", "who is your boss", "who do you serve"], ["I work for you!"], None),
    ("meaning_of_life", ["what is the meaning of life", "why are we here", "what's the purpose of life"],
     ["42. Or, more seriously: whatever you decide makes it meaningful."], None),
    ("maybe", ["maybe", "i'm not sure", "perhaps", "possibly", "i don't know"], ["Take your time!"], None),
    ("cancel", ["cancel", "never mind", "forget it", "stop that", "cancel that request"],
     ["Okay, cancelled."], None),
    ("out_of_scope", ["book me a flight", "order a pizza", "transfer money to my savings", "play some music",
                      "call my mom", "set an alarm for 7am", "turn off the lights"],
     ["I can't do that — I run offline with no access to apps, the internet, or your accounts. "
      "Try 'what can you do'."], None),
]

# ---- online data: CLINC150 (intent benchmark) + WebQuestions (real Google questions) ----
CLINC_MAP = {"greeting": "greeting", "goodbye": "goodbye", "thank_you": "thanks", "what_is_your_name": "identity",
             "who_made_you": "identity", "are_you_a_bot": "identity", "change_ai_name": "identity",
             "what_can_i_ask_you": "capabilities", "tell_joke": "joke", "fun_fact": "fact", "flip_coin": "coin",
             "roll_dice": "dice", "time": "time", "date": "date", "calculator": "math", "weather": "weather",
             "definition": "knowledge", "yes": "yes", "no": "no", "maybe": "maybe", "cancel": "cancel",
             "spelling": "spelling", "measurement_conversion": "convert", "shopping_list_update": "list_add",
             "todo_list_update": "list_add", "shopping_list": "list_show", "todo_list": "list_show",
             "reminder_update": "remember", "reminder": "recall", "user_name": "user_name",
             "change_user_name": "change_user_name", "repeat": "repeat", "what_are_your_hobbies": "hobbies",
             "where_are_you_from": "origin", "how_old_are_you": "age", "do_you_have_pets": "pets",
             "who_do_you_work_for": "boss", "meaning_of_life": "meaning_of_life"}


def load_online():
    try:
        from datasets import load_dataset
    except ImportError:
        print("(datasets not installed — building from handwritten examples only)")
        return {}, {}
    clinc = load_dataset("clinc/clinc_oos", "plus")
    names = clinc["train"].features["intent"].names
    train, test = {}, {}
    rnd = random.Random(0)
    for split, dest in (("train", train), ("validation", train), ("test", test)):
        for row in clinc[split]:
            tag = CLINC_MAP.get(names[row["intent"]], "out_of_scope")
            dest.setdefault(tag, []).append(row["text"])
    hru = re.compile(r"how (are|is|have|has)|how's|hows|doing|going|feeling|you (ok|okay|alright|well)")
    for d in (train, test):  # CLINC files "hi, how are you doing" under greeting — that's how_are_you
        moved = [x for x in d.get("greeting", []) if hru.search(x)]
        d["greeting"] = [x for x in d.get("greeting", []) if not hru.search(x)]
        d.setdefault("how_are_you", []).extend(moved)
    for d in (train, test):  # out-of-scope is huge; keep it from drowning the other classes
        rnd.shuffle(d["out_of_scope"]); d["out_of_scope"] = d["out_of_scope"][:4000 if d is train else 600]
    emo = load_dataset("dair-ai/emotion")  # tweets labelled with feelings -> how the user feels
    mood = {0: "user_bad", 1: "user_good", 3: "user_bad", 4: "user_bad"}
    for split, dest, cap in (("train", train, 350), ("test", test, 60)):
        rows = [r for r in emo[split] if r["label"] in mood and 3 <= len(r["text"].split()) <= 9]
        rnd.shuffle(rows)
        for tag in ("user_bad", "user_good"):
            dest.setdefault(tag, []).extend([r["text"] for r in rows if mood[r["label"]] == tag][:cap])
    web = load_dataset("Stanford/web_questions")
    train.setdefault("knowledge", []).extend(q.rstrip("?") for q in web["train"]["question"])
    test.setdefault("knowledge", []).extend(q.rstrip("?") for q in web["test"]["question"][:600])
    return train, test


online_train, online_test = load_online()
data = {"intents": []}
for t, p, r, tool in INTENTS + EXTRA:
    pats = sorted(set(p) | set(online_train.get(t, [])))
    data["intents"].append(dict(tag=t, patterns=pats, responses=r, **({"tool": tool} if tool else {})))
json.dump(data, open(OUT, "w"), indent=1)
json.dump(online_test, open(OUT.replace("intents.json", "intents_test.json"), "w"))
print(f"Wrote {sum(len(i['patterns']) for i in data['intents'])} examples across {len(data['intents'])} intents"
      f" (+{sum(map(len, online_test.values()))} held-out test sentences)")
