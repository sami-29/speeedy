class G2P:
    def __init__(self, vocab, british: bool = False):
        raise NotImplementedError

    def phonemize(self, text, words):
        raise NotImplementedError

    def oov(self, word: str) -> str:
        raise NotImplementedError
