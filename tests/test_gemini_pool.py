"""Unit tests for studio.config key management and studio.gemini_pool failover."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from studio import config, gemini_pool


def _ok_body(payload: dict) -> str:
    return json.dumps({
        "candidates": [
            {"content": {"parts": [{"text": json.dumps(payload)}]}, "finishReason": "STOP"}
        ]
    })


class TestGeminiPool(unittest.TestCase):
    def setUp(self) -> None:
        self._td = tempfile.TemporaryDirectory()
        self.tmp = Path(self._td.name)
        self.keys_file = self.tmp / "keys.json"
        self.settings_file = self.tmp / "settings.json"
        self.keys_file.write_text(json.dumps({"keys": []}), encoding="utf-8")
        config.save_settings(
            {
                "default_model": "gemini-3.5-flash-lite",
                "fallback_model": "gemini-3.5-flash",
                "model_fallback": True,
                "key_strategy": "priority",
            },
            settings_file=self.settings_file,
        )
        gemini_pool.reset_pool_health()

    def tearDown(self) -> None:
        gemini_pool.reset_pool_health()
        self._td.cleanup()

    def test_key_crud_masking_and_reorder(self) -> None:
        k1 = config.add_key("Primary", "SECRET_KEY_AAA_1111", keys_file=self.keys_file)
        k2 = config.add_key("Backup", "SECRET_KEY_BBB_2222", keys_file=self.keys_file)

        self.assertNotIn("SECRET_KEY_AAA_1111", json.dumps(k1))
        self.assertEqual(k1["masked"], "SECR...1111")
        self.assertEqual(k2["priority"], 2)

        with self.assertRaises(ValueError):
            config.add_key("Dup", "SECRET_KEY_AAA_1111", keys_file=self.keys_file)

        reordered = config.reorder_keys([k2["id"], k1["id"]], keys_file=self.keys_file)
        self.assertEqual([k["id"] for k in reordered], [k2["id"], k1["id"]])
        self.assertEqual([k["priority"] for k in reordered], [1, 2])
        self.assertNotIn("SECRET_KEY", json.dumps(reordered))

        updated = config.update_key(k1["id"], label="Renamed", enabled=False, keys_file=self.keys_file)
        self.assertEqual(updated["label"], "Renamed")
        self.assertFalse(updated["enabled"])

        self.assertTrue(config.delete_key(k2["id"], keys_file=self.keys_file))
        self.assertFalse(config.delete_key("nonexistent", keys_file=self.keys_file))

    def test_priority_failover_on_429_and_401(self) -> None:
        k1 = config.add_key("K1", "KEY_ONE_11111111", keys_file=self.keys_file)
        k2 = config.add_key("K2", "KEY_TWO_22222222", keys_file=self.keys_file)
        k3 = config.add_key("K3", "KEY_THR_33333333", keys_file=self.keys_file)
        calls: list[str] = []

        def transport(*, api_key, model, parts, schema, temperature, timeout, max_output_tokens):
            calls.append(api_key)
            if api_key == "KEY_ONE_11111111":
                return 401, json.dumps({"error": {"message": "API key invalid"}})
            if api_key == "KEY_TWO_22222222":
                return 429, json.dumps({"error": {"message": "Quota exceeded"}})
            return 200, _ok_body({"ok": True})

        parsed, meta = gemini_pool.call_gemini_json(
            [{"text": "hi"}],
            keys_file=self.keys_file,
            settings_file=self.settings_file,
            transport=transport,
        )
        self.assertEqual(parsed, {"ok": True})
        self.assertEqual(meta["key_id"], k3["id"])
        self.assertEqual(calls, ["KEY_ONE_11111111", "KEY_TWO_22222222", "KEY_THR_33333333"])

        status_by_id = {s["id"]: s for s in gemini_pool.get_pool_status(keys_file=self.keys_file)}
        self.assertEqual(status_by_id[k1["id"]]["health"], "invalid")
        self.assertEqual(status_by_id[k2["id"]]["health"], "cooldown")
        self.assertEqual(status_by_id[k3["id"]]["health"], "healthy")
        self.assertEqual(status_by_id[k3["id"]]["success_count"], 1)

    def test_schema_retry_and_model_fallback(self) -> None:
        config.add_key("K1", "KEY_ALPHA_123456", keys_file=self.keys_file)
        seen: list[tuple[str, bool]] = []

        def transport(*, api_key, model, parts, schema, temperature, timeout, max_output_tokens):
            seen.append((model, schema is not None))
            if model == "gemini-3.5-flash-lite":
                return 404, json.dumps({"error": {"message": "Model not found"}})
            if schema is not None:
                return 400, json.dumps({"error": {"message": "responseSchema unsupported"}})
            return 200, _ok_body({"answer": 42})

        parsed, meta = gemini_pool.call_gemini_json(
            [{"text": "hi"}],
            schema={"type": "OBJECT"},
            keys_file=self.keys_file,
            settings_file=self.settings_file,
            transport=transport,
        )
        self.assertEqual(parsed, {"answer": 42})
        self.assertEqual(meta["model"], "gemini-3.5-flash")
        self.assertEqual(
            seen,
            [
                ("gemini-3.5-flash-lite", True),
                ("gemini-3.5-flash", True),
                ("gemini-3.5-flash", False),
            ],
        )

    def test_round_robin_rotates_keys(self) -> None:
        config.save_settings({"key_strategy": "round_robin"}, settings_file=self.settings_file)
        k1 = config.add_key("K1", "RR_KEY_11111111", keys_file=self.keys_file)
        k2 = config.add_key("K2", "RR_KEY_22222222", keys_file=self.keys_file)
        used_ids: list[str] = []

        def transport(**kwargs):
            return 200, _ok_body({"ok": True})

        for _ in range(4):
            _, meta = gemini_pool.call_gemini_json(
                [{"text": "ping"}],
                keys_file=self.keys_file,
                settings_file=self.settings_file,
                transport=transport,
            )
            used_ids.append(meta["key_id"])

        self.assertEqual(used_ids, [k1["id"], k2["id"], k1["id"], k2["id"]])

    def test_extract_json_and_test_all_keys(self) -> None:
        self.assertEqual(gemini_pool.extract_json('{"a": 1}'), {"a": 1})
        self.assertEqual(gemini_pool.extract_json("```json\n{\"b\": 2}\n```"), {"b": 2})
        self.assertEqual(gemini_pool.extract_json("Here is result: [1, 2, 3] done"), [1, 2, 3])
        with self.assertRaises(gemini_pool.GeminiPoolError):
            gemini_pool.extract_json("no json here")

        k1 = config.add_key("Good", "GOOD_KEY_999999", keys_file=self.keys_file)
        k2 = config.add_key("Bad", "BAD_KEY_0000000", keys_file=self.keys_file)

        def transport(*, api_key, **kwargs):
            if api_key == "GOOD_KEY_999999":
                return 200, _ok_body({"ok": True})
            return 403, json.dumps({"error": {"message": "Forbidden"}})

        results = gemini_pool.test_all_keys(
            keys_file=self.keys_file,
            settings_file=self.settings_file,
            transport=transport,
        )
        by_id = {r["id"]: r for r in results}
        self.assertTrue(by_id[k1["id"]]["ok"])
        self.assertFalse(by_id[k2["id"]]["ok"])

    def test_optional_label_and_bulk_import(self) -> None:
        k_auto = config.add_key("", "AUTO_LABEL_KEY_1111", keys_file=self.keys_file)
        self.assertEqual(k_auto["label"], "Key 1")

        bulk_text = "\n".join([
            "# comment line",
            "AUTO_LABEL_KEY_1111",
            "PLAIN_KEY_TWO_2222",
            "Team Key: LABELED_KEY_THREE_3333",
            "Batch 4, COMMA_KEY_FOUR_4444",
            "AIzaCOMMA_ONE_55555555, AIzaCOMMA_TWO_66666666",
            "PLAIN_KEY_TWO_2222",
        ])
        res = config.add_keys_bulk(bulk_text, enabled=True, keys_file=self.keys_file)
        self.assertEqual(res["added_count"], 5)
        self.assertEqual(res["skipped_count"], 2)
        self.assertNotIn("LABELED_KEY_THREE_3333", json.dumps(res))
        labels = [k["label"] for k in res["added"]]
        self.assertIn("Team Key", labels)
        self.assertIn("Batch 4", labels)
        self.assertIn("Key 2", labels)

    def test_system_instruction_forwarded_only_when_provided(self) -> None:
        config.add_key("K1", "SYS_KEY_11111111", keys_file=self.keys_file)
        captured: list[dict] = []

        def transport(**kwargs):
            captured.append(kwargs)
            return 200, _ok_body({"ok": True})

        gemini_pool.call_gemini_json(
            [{"text": "hello"}],
            system_instruction="Strict anti-similarity rule",
            keys_file=self.keys_file,
            settings_file=self.settings_file,
            transport=transport,
        )
        self.assertEqual(captured[-1].get("system_instruction"), "Strict anti-similarity rule")

        gemini_pool.call_gemini_json(
            [{"text": "plain"}],
            keys_file=self.keys_file,
            settings_file=self.settings_file,
            transport=transport,
        )
        self.assertNotIn("system_instruction", captured[-1])


if __name__ == "__main__":
    unittest.main()
