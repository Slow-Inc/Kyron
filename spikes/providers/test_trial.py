import sys
import tempfile
import types
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

import trial


class _FakeArray:
    def __init__(self, rows):
        self._rows = rows

    def __getitem__(self, mask):
        if isinstance(mask, int):
            return _FakeArray(self._rows[mask])
        filtered = [row for row, keep in zip(self._rows, mask) if keep]
        return _FakeArray(filtered)

    def mean(self, axis=0):
        assert axis == 0
        cols = len(self._rows[0])
        return _FakeVector([sum(r[c] for r in self._rows) / len(self._rows) for c in range(cols)])


class _FakeVector:
    def __init__(self, values):
        self._values = values

    def tolist(self):
        return list(self._values)


class TrialAdaptersTest(unittest.TestCase):
    def test_embedding_supports_e5_prefix_and_mean_pooling(self):
        seen_texts = []

        class FakeTokenizer:
            def enable_truncation(self, max_length):
                self.max_length = max_length

            def encode(self, text):
                seen_texts.append(text)
                return types.SimpleNamespace(ids=[1, 2, 0], attention_mask=[1, 1, 0], type_ids=[0, 0, 0])

        class FakeSession:
            def get_inputs(self):
                return [types.SimpleNamespace(name="input_ids"), types.SimpleNamespace(name="attention_mask")]

            def run(self, outputs, feed):
                assert outputs == ["last_hidden_state"]
                return [_FakeArray([[[1.0, 3.0], [3.0, 5.0], [99.0, 99.0]]])]

        fake_np = types.SimpleNamespace(
            asarray=lambda value, dtype=None: [bool(x) for x in value] if dtype is bool else value
        )
        fake_ort = types.SimpleNamespace(InferenceSession=lambda *a, **k: FakeSession())
        fake_tok = types.SimpleNamespace(Tokenizer=types.SimpleNamespace(from_file=lambda *a: FakeTokenizer()))

        with patch.dict(sys.modules, {"numpy": fake_np, "onnxruntime": fake_ort, "tokenizers": fake_tok}):
            embed_e5 = trial.embedding(Path("model"), e5=True)
            vec_q = embed_e5("hello", query=True)
            vec_p = embed_e5("world", query=False)
            embed_plain = trial.embedding(Path("model"), e5=False)
            vec_plain = embed_plain("raw", query=True)

        self.assertEqual(seen_texts, ["query: hello", "passage: world", "raw"])
        self.assertEqual(vec_q, [2.0, 4.0])
        self.assertEqual(vec_p, [2.0, 4.0])
        self.assertEqual(vec_plain, [2.0, 4.0])

    def test_speech_model_hashes_audio_and_joins_segments(self):
        with tempfile.TemporaryDirectory() as tmp:
            audio = Path(tmp)
            expected_hashes = []
            for idx, (lang, _) in enumerate(trial.speech):
                payload = f"wav-{idx}-{lang}".encode("utf-8")
                (audio / f"{idx}-{lang}.wav").write_bytes(payload)
                expected_hashes.append(sha256(payload).hexdigest())

            calls = []

            class FakeWhisper:
                def __init__(self, directory, device, compute_type, local_files_only):
                    self.init = (directory, device, compute_type, local_files_only)

                def transcribe(self, path, language, beam_size, condition_on_previous_text, temperature):
                    calls.append((Path(path).name, language, beam_size, condition_on_previous_text, temperature))
                    return [types.SimpleNamespace(text=" hello "), types.SimpleNamespace(text=" world ")], {}

            fake_fw = types.SimpleNamespace(WhisperModel=FakeWhisper)
            with patch.dict(sys.modules, {"faster_whisper": fake_fw}):
                transcribe, hashes = trial.speech_model(Path("whisper-dir"), audio)
                text0 = transcribe(0, trial.speech[0][0])
                text1 = transcribe(1, trial.speech[1][0])

            self.assertEqual(hashes, expected_hashes)
            self.assertEqual(text0, "hello world")
            self.assertEqual(text1, "hello world")
            self.assertEqual(
                calls,
                [
                    (f"0-{trial.speech[0][0]}.wav", trial.speech[0][0], 1, False, 0),
                    (f"1-{trial.speech[1][0]}.wav", trial.speech[1][0], 1, False, 0),
                ],
            )


if __name__ == "__main__":
    unittest.main()
