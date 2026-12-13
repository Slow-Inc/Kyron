"""Run one approved, local model. No cloud API or automatic model downloads."""
import argparse
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path

from cases import speech
from evaluate import report


def chat(port, model, prompt):
    # Fixed loopback address. Do not follow redirects or use system proxies.
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=45)
    try:
        body = json.dumps({"model": model, "messages": [{"role": "user", "content": prompt}],
                           "temperature": 0, "max_tokens": 48, "seed": 42})
        conn.request("POST", "/v1/chat/completions", body, {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError(f"Local model HTTP {response.status}")
        return json.load(response)["choices"][0]["message"]["content"]
    finally:
        conn.close()


def embedding(directory, e5):
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=128)
    session = ort.InferenceSession(str(directory / "onnx/model_quantized.onnx"),
                                   providers=["CPUExecutionProvider"])

    def embed(text, query):
        if e5:
            text = ("query: " if query else "passage: ") + text
        encoded = tokenizer.encode(text)
        inputs = {"input_ids": encoded.ids, "attention_mask": encoded.attention_mask,
                  "token_type_ids": encoded.type_ids}
        feed = {i.name: np.asarray([inputs[i.name]], dtype="int64") for i in session.get_inputs()}
        hidden = session.run(["last_hidden_state"], feed)[0][0]
        return hidden[np.asarray(encoded.attention_mask, dtype=bool)].mean(axis=0).tolist()

    return embed


def speech_model(directory, audio):
    os.environ["HF_HUB_OFFLINE"] = "1"
    from faster_whisper import WhisperModel

    paths = [audio / f"{i}-{lang}.wav" for i, (lang, _) in enumerate(speech)]
    hashes = [sha256(path.read_bytes()).hexdigest() for path in paths]
    engine = WhisperModel(str(directory), device="cpu", compute_type="int8", local_files_only=True)

    def transcribe(i, language):
        segments, _ = engine.transcribe(str(paths[i]), language=language, beam_size=1,
                                        condition_on_previous_text=False, temperature=0)
        return " ".join(s.text.strip() for s in segments)

    return transcribe, hashes


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=["llm", "embedding", "stt"])
    parser.add_argument("--model", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--directory", type=Path)
    parser.add_argument("--audio", type=Path)
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new result path")
    hashes = []
    if args.kind == "llm":
        def run(prompt):
            return chat(args.port, args.model, prompt)
    else:
        if not args.directory or not args.directory.is_dir():
            parser.error("Expected a local model directory")
        if args.kind == "embedding":
            run = embedding(args.directory, "e5" in args.model.lower())
        else:
            if not args.audio:
                parser.error("Expected a directory with four approved synthetic WAV files")
            run, hashes = speech_model(args.directory, args.audio)
    result = report(args.kind, args.model, args.revision, run)
    if hashes:
        result["audio_sha256"] = hashes
    with args.output.open("x", encoding="utf8") as file:
        json.dump(result, file, ensure_ascii=False, indent=2)
    print(json.dumps({k: v for k, v in result.items() if k != "rows"}))


if __name__ == "__main__":
    main()
