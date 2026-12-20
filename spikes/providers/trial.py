"""Use OpenCode Go for LLMs. Embedding and speech trials are separate."""
import argparse
from hashlib import sha256
import re
import subprocess
import json
import os
from pathlib import Path

from cases import speech
from evaluate import report


def go_model(model, approved):
    match = re.fullmatch(r"opencode-go/([A-Za-z0-9][A-Za-z0-9._-]*)", model)
    if not match or not approved:
        raise ValueError("LLM trials require --allow-go and --model opencode-go/<model-id>")
    return match[1]


def go_command(model_id, variant=None):
    adapter = Path(__file__).with_name("go.mjs")
    cmd = ["node", "--env-file-if-exists=.env.opencode.local", str(adapter), model_id]
    if variant:
        cmd.append(variant)
    return cmd


def go_report(model, revision, approved, limit=None, variant=None):
    model_id = go_model(model, approved)
    with subprocess.Popen(go_command(model_id, variant), stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True, encoding="utf-8") as child:
        def generate(prompt):
            child.stdin.write(json.dumps(prompt) + "\n")
            child.stdin.flush()
            line = child.stdout.readline()
            if not line:
                raise RuntimeError("OpenCode Go trial stopped before completion")
            return json.loads(line)

        result = report("llm", model, revision, generate, limit=limit)
        if variant:
            result["variant"] = variant
        return result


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
    parser.add_argument("--allow-go", action="store_true", help="Send the synthetic prompts to OpenCode Go")
    parser.add_argument("--limit", type=int, help="Limit LLM trial to the first N synthetic questions")
    parser.add_argument("--variant", help="Optional model variant such as low for reasoning effort")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new result path")
    if args.limit is not None and (args.kind != "llm" or args.limit < 1):
        parser.error("--limit must be at least 1 and is only supported for llm trials")
    if args.variant and args.kind != "llm":
        parser.error("--variant is only supported for llm trials")
    hashes = []
    if args.kind == "llm":
        result = go_report(args.model, args.revision, args.allow_go, limit=args.limit, variant=args.variant)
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
