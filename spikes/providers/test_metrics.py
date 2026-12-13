import unittest

from metrics import answer_score


class Metrics(unittest.TestCase):
    def test_requires_exact_answer_and_evidence(self):
        self.assertTrue(answer_score("  merged [P2]\n", "MERGED", "P2"))
        for text in ("NOT MERGED [P2]", "merged [P3]", "merged", "merged [P2] [P1]"):
            self.assertFalse(answer_score(text, "MERGED", "P2"))
        self.assertTrue(answer_score("UNKNOWN", "UNKNOWN", None))
        self.assertFalse(answer_score("UNKNOWN [P2]", "UNKNOWN", None))

    def test_retrieval_reports_rank_and_excludes_unanswerable_queries(self):
        from metrics import rank
        self.assertEqual(rank([0.1, 0.8, 0.2], 2), 2)
        self.assertIsNone(rank([0.1, 0.8, 0.2], None))
        self.assertEqual(rank([0.5, 0.5], 1), 2)

    def test_speech_error_counts_are_not_capped_at_one_hundred_percent(self):
        from metrics import speech_errors
        self.assertEqual(speech_errors("th", "งาน", "งาน ดี"), (2, 3))
        self.assertEqual(speech_errors("en", "Check now.", "check"), (1, 2))
        self.assertEqual(speech_errors("en", "review", "review now please"), (2, 1))
        self.assertEqual(speech_errors("th", "น้ำ", ""), (3, 3))

    def test_dataset_has_balanced_languages_and_traceable_sources(self):
        from cases import cases, documents
        self.assertEqual(len({q["question"] for q in cases}), 40)
        self.assertEqual(sum(q["language"] == "th" for q in cases), 20)
        self.assertEqual(sum(q["source"] is None for q in cases), 8)
        for q in cases:
            if q["source"]:
                self.assertIn(q["answer"], documents[q["source"]])
                self.assertIn(q["source"], q["context"])
            else:
                self.assertEqual(q["answer"], "UNKNOWN")

    def test_llm_trial_keeps_gold_out_of_prompt_and_counts_abstentions(self):
        from evaluate import evaluate_llm
        prompts = []
        def abstain(prompt):
            prompts.append(prompt)
            return "UNKNOWN"
        summary, rows = evaluate_llm(abstain)
        self.assertEqual(len(rows), 40)
        self.assertEqual(summary["correct"], 8)
        self.assertEqual(summary["correct_unknown"], 8)
        self.assertNotIn("MERGED [P1]", prompts[0])
        self.assertNotIn("Garden", prompts[0])

    def test_embedding_ranks_only_answerable_questions_with_consistent_dimensions(self):
        from evaluate import evaluate_embedding
        summary, rows = evaluate_embedding(lambda text, query: [1., 0.])
        self.assertEqual(len(rows), 32)
        self.assertEqual(summary["top1"], 0)
        self.assertEqual(summary["dimension"], 2)
        with self.assertRaises(ValueError):
            evaluate_embedding(lambda text, query: [1.] if query else [1., 0.])

    def test_empty_transcripts_score_full_error_independently_per_language(self):
        from evaluate import evaluate_speech
        summary, rows = evaluate_speech(lambda index, lang: "")
        self.assertEqual(len(rows), 4)
        self.assertEqual(summary["th_cer"], 1.)
        self.assertEqual(summary["en_wer"], 1.)

    def test_report_records_version_cost_latency_and_failures_without_raw_vectors(self):
        from evaluate import report
        result = report("llm", "synthetic-baseline", "1", lambda prompt: "UNKNOWN")
        self.assertEqual(result["correct"], 8)
        self.assertEqual(result["errors"], 32)
        self.assertEqual(result["api_usd"], 0)
        self.assertGreaterEqual(result["p95_ms"], result["p50_ms"])
        self.assertEqual(len(result["rows"]), 40)
        self.assertEqual(result["by_language"]["th"]["correct"], 4)

    def test_local_chat_reads_utf8_without_sending_labels(self):
        import json
        from http.server import BaseHTTPRequestHandler, HTTPServer
        from threading import Thread
        from trial import chat
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                seen.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"choices":[{"message":{"content":"UNKNOWN"}}]}')

            def log_message(self, *args):
                pass

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = Thread(target=server.handle_request, daemon=True)
            thread.start()
            self.assertEqual(chat(server.server_port, "stub", "ทดสอบ"), "UNKNOWN")
            thread.join(timeout=2)
        self.assertEqual(seen[0]["messages"], [{"role": "user", "content": "ทดสอบ"}])
