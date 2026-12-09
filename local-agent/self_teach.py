"""Automatic teach loop: quiz the bot, teach it its mistakes, retrain, re-quiz.

Probes are split in two: mistakes on the TEACH half are added to intents.json;
the CHECK half is never taught, so its score is an honest measure of improvement.

    .venv/bin/python self_teach.py [rounds]
"""
import json, random, sys
import agent

PROBES = {
    "greeting": ["hey hey", "good day to you", "hello hello", "hi again", "yo what's good", "heya", "greetings bot",
                 "hello agent", "morning bot", "hey you"],
    "goodbye": ["i'm off now", "catch ya", "i'm leaving", "bye for now", "see you soon", "goodnight bot",
                "time to go", "signing off", "talk soon", "i'm out"],
    "thanks": ["much appreciated", "thanks buddy", "thank u so much", "that's very kind", "big thanks",
               "thanks for the help", "cheers mate", "ty bot"],
    "how_are_you": ["how are things with you", "you good?", "how's life treating you", "how are you feeling today",
                    "everything ok with you", "how goes it"],
    "user_good": ["i'm feeling great today", "i'm happy", "today was awesome", "i feel fantastic",
                  "i'm in a good mood", "life is good"],
    "user_bad": ["i'm feeling really sad", "today was awful", "i feel anxious", "i'm so angry right now",
                 "i feel terrible", "i'm depressed"],
    "identity": ["are you a person", "what kind of ai are you", "what should i call you", "who built you",
                 "are you a machine", "what is your name bot"],
    "capabilities": ["what are you good at", "what tasks can you do", "how can you help", "what features do you have",
                     "what commands do you know", "give me a list of things you can do"],
    "time": ["what's the time now", "got the time", "current time please", "tell me what time it is",
             "what time do you have", "what's the clock say"],
    "date": ["what's the date today", "which date is it", "what day of the week is it", "today is what day",
             "tell me today's date", "what is the date"],
    "math": ["what's 45 divided by 9", "17 plus 25", "multiply 6 and 7", "how much is 99 minus 33",
             "calculate 3.5 times 4", "sqrt is hard but what is 12 * 12"],
    "joke": ["make me giggle", "tell me something hilarious", "know a good joke", "joke time",
             "say a funny thing", "i want to hear a joke"],
    "fact": ["share a fun fact", "tell me a random fact", "give me some trivia", "surprise me with a fact",
             "teach me a cool fact", "any interesting facts"],
    "coin": ["toss a coin for me", "heads or tails please", "flip it", "do a coin flip", "can you flip a coin"],
    "dice": ["roll the dice", "throw a die", "roll a six sided die", "give me a dice roll", "can you roll a die"],
    "remember": ["remember that my birthday is in june", "please remember my locker code is 42",
                 "note that i parked on level 3", "don't forget i have a dentist appointment",
                 "remember my wifi password is on the fridge", "keep in mind i'm allergic to nuts"],
    "recall": ["what notes do you have", "what have i told you", "what did i ask you to remember",
               "tell me my notes", "do you remember what i said", "show me what you remember"],
    "forget": ["erase my notes", "clear your memory", "forget what i told you", "delete all my notes",
               "wipe everything you remember"],
    "knowledge": ["what is a volcano", "who was isaac newton", "tell me about ancient egypt",
                  "what is photosynthesis", "who discovered penicillin", "what is the capital of germany",
                  "how do vaccines work", "what are black holes made of", "who was cleopatra",
                  "explain the theory of relativity", "where is the great wall of china", "what is an earthquake"],
    "spelling": ["how do you spell accommodate", "spell the word beautiful", "what's the correct spelling of receive",
                 "can you spell rhythm", "how is necessary spelled"],
    "convert": ["convert 10 miles to km", "how many grams in a pound", "what is 25 c in fahrenheit",
                "convert 3 feet to cm", "how many liters is 2 gallons", "5 kg in pounds"],
    "list_add": ["add bananas to my shopping list", "put dentist on my todo list", "add buy stamps to my to do list",
                 "please add apples to the grocery list", "add laundry to my tasks"],
    "list_show": ["show me my shopping list", "what's on my todo list", "read out my to do list",
                  "what's left on my grocery list", "what tasks do i have"],
    "user_name": ["what is my name", "do you remember my name", "tell me my name", "what do you call me"],
    "change_user_name": ["call me captain", "from now on call me max", "my name is priya", "please call me boss",
                         "i'd like you to call me sam"],
    "repeat": ["could you repeat that", "say it again please", "repeat what you said", "one more time please"],
    "compliment": ["you are really smart", "great work bot", "you're the best bot", "that was clever",
                   "i'm impressed"],
    "insult": ["you're so dumb", "worst answer ever", "you are useless", "stupid bot", "you suck at this"],
    "yes": ["yes please", "yeah sure", "correct", "that's right", "yep definitely"],
    "no": ["no thank you", "nope not really", "no way", "absolutely not", "nah i'm good"],
    "weather": ["is it going to rain today", "what's the weather like", "how cold is it outside",
                "will it be sunny tomorrow", "what's the forecast"],
    "out_of_scope": ["book a table for two", "send an email to my boss", "order me an uber", "play my playlist",
                     "check my bank balance", "set a timer for 10 minutes", "what's my credit score"],
    "meaning_of_life": ["what's the point of life", "why do we exist", "what is the meaning of it all"],
    "cancel": ["never mind that", "cancel it", "forget about it", "stop, cancel"],
}


def split():
    rnd = random.Random(42)
    teach, check = [], []
    for tag, qs in PROBES.items():
        qs = qs[:]; rnd.shuffle(qs)
        half = len(qs) // 2
        teach += [(q, tag) for q in qs[:half]]; check += [(q, tag) for q in qs[half:]]
    return teach, check


def quiz(bot, probes):
    misses = [(q, t, bot.predict(q)[0]) for q, t in probes if bot.predict(q)[0] != t]
    return 1 - len(misses) / len(probes), misses


def main(rounds=2):
    teach, check = split()
    for r in range(rounds + 1):
        bot = agent.Agent()
        t_acc, t_miss = quiz(bot, teach)
        c_acc, c_miss = quiz(bot, check)
        print(f"round {r}: teach-set {t_acc:.0%}   never-taught check-set {c_acc:.0%}")
        for q, want, got in c_miss[:8]:
            print(f"   still wrong: {q!r:42} want {want:14} got {got}")
        if r == rounds or not t_miss:
            break
        data = json.load(open(agent.INTENTS))
        by_tag = {i["tag"]: i for i in data["intents"]}
        for q, want, _ in t_miss:
            for _ in range(3):  # a few copies so a single correction actually moves the model
                by_tag[want]["patterns"].append(q)
        json.dump(data, open(agent.INTENTS, "w"), indent=1)
        print(f"   taught {len(t_miss)} corrections: " + ", ".join(f"{q!r}->{w}" for q, w, _ in t_miss[:6])
              + (" ..." if len(t_miss) > 6 else ""))
        agent.train(quiet=True)


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 2)
