MAX_PHONEMES = 510


class NothingToSay(Exception):
    pass


class Synthesizer:
    def __init__(self, model):
        raise NotImplementedError

    def synthesize(self, text: str, voice: str, speed: float):
        raise NotImplementedError
