import unicodedata


def answer_score(text, answer, source):
    expected = answer if source is None else f"{answer} [{source}]"
    return " ".join(text.split()).casefold() == expected.casefold()


def rank(scores, target):
    if target is None:
        return None
    # Pessimistic tie break prevents a constant vector from winning by document order.
    return sum(score >= scores[target] for score in scores)


def speech_errors(language, reference, transcript):
    """Return edit distance and reference length for micro-averaged CER or WER."""
    def units(text):
        normalized = unicodedata.normalize("NFC", text).casefold()
        cleaned = "".join(" " if unicodedata.category(c).startswith("P") else c for c in normalized)
        return "".join(cleaned.split()) if language == "th" else cleaned.split()

    expected, heard = units(reference), units(transcript)
    row = list(range(len(heard) + 1))
    for i, word in enumerate(expected, 1):
        prev, row = row, [i]
        for j, guess in enumerate(heard, 1):
            row.append(min(row[-1] + 1, prev[j] + 1, prev[j - 1] + (word != guess)))
    return row[-1], len(expected)
