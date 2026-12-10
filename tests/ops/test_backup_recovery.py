"""Exercise the monitor's marker history without reaching GitHub or Telegram."""

import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock


SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/backup-recovery.py'
SPEC = importlib.util.spec_from_file_location('backup_recovery', SCRIPT)
monitor = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(monitor)


class BackupRecoveryTests(unittest.TestCase):
    def test_one_recovery_per_incident_across_missing_runs(self):
        incident, claim = None, None
        self.assertFalse(monitor.marker_needed(monitor.RECOVERY, incident, claim))
        self.assertTrue(monitor.marker_needed(monitor.INCIDENT, incident, claim))
        incident = 10
        self.assertFalse(monitor.marker_needed(monitor.INCIDENT, incident, claim))
        self.assertTrue(monitor.marker_needed(monitor.RECOVERY, incident, claim))
        claim = 20
        self.assertFalse(monitor.marker_needed(monitor.RECOVERY, incident, claim))
        self.assertTrue(monitor.marker_needed(monitor.INCIDENT, incident, claim))
        self.assertTrue(monitor.marker_needed(monitor.RECOVERY, 30, claim))

    def test_only_active_markers_from_this_repository_and_main_are_accepted(self):
        name = monitor.INCIDENT
        run = {'repository_id': 1, 'head_repository_id': 1, 'head_branch': 'main'}
        artifact = {'name': name, 'expired': False, 'workflow_run': run, 'created_at': '2026-12-10T09:00:00Z'}
        pages = [
            [{**artifact, 'id': 3}, {**artifact, 'id': 5, 'expired': True},
             {**artifact, 'id': 6, 'workflow_run': {**run, 'head_repository_id': 2}}],
            [{**artifact, 'id': 4}, {**artifact, 'id': 7, 'workflow_run': {**run, 'head_branch': 'feature'}},
             {**artifact, 'id': 8, 'name': monitor.RECOVERY}],
        ]
        connection = mock.Mock()
        responses = []
        for index, markers in enumerate(pages):
            response = mock.Mock(status=200)
            response.read.return_value = json.dumps({'artifacts': markers}).encode()
            response.getheader.return_value = '<https://untrusted.invalid>; rel="next"' if index == 0 else ''
            responses.append(response)
        connection.getresponse.side_effect = responses
        marker = monitor.latest_marker(connection, 'bron/repo', 1, 'synthetic', name)
        self.assertEqual(marker[1], 4)
        self.assertEqual(connection.request.call_count, 2)
        for page, call in enumerate(connection.request.call_args_list, start=1):
            self.assertEqual(call.args, ('GET', f'/repos/bron/repo/actions/artifacts?name={name}&per_page=100&page={page}'))

    def test_unknown_state_never_opens_or_claims_a_notice(self):
        with tempfile.TemporaryDirectory() as temporary, \
             mock.patch.dict(os.environ, {'GITHUB_REPOSITORY': 'bron/repo', 'GITHUB_REPOSITORY_ID': '1',
                                         'GITHUB_TOKEN': 'synthetic', 'RUNNER_TEMP': temporary,
                                         'GITHUB_OUTPUT': f'{temporary}/output'}), \
             mock.patch.object(monitor.http.client, 'HTTPSConnection'), \
             mock.patch.object(monitor, 'latest_marker', side_effect=ValueError('token synthetic')), \
             mock.patch.object(monitor.sys, 'argv', [str(SCRIPT), monitor.RECOVERY]), \
             mock.patch('sys.stdout', io.StringIO()) as output:
            self.assertEqual(monitor.main(), 1)
            self.assertEqual(output.getvalue(), 'BACKUP_TELEGRAM_STATE_UNAVAILABLE\n')
            self.assertEqual(list(Path(temporary).iterdir()), [])

    def test_confirmed_incident_prepares_a_claim_and_previously_claimed_one_is_ignored(self):
        with tempfile.TemporaryDirectory() as temporary, \
             mock.patch.dict(os.environ, {'GITHUB_REPOSITORY': 'bron/repo', 'GITHUB_REPOSITORY_ID': '1',
                                         'GITHUB_TOKEN': 'synthetic', 'RUNNER_TEMP': temporary,
                                         'GITHUB_OUTPUT': f'{temporary}/output'}), \
             mock.patch.object(monitor.http.client, 'HTTPSConnection'), \
             mock.patch.object(monitor, 'latest_marker', side_effect=[10, 20, 10, None]), \
             mock.patch.object(monitor.sys, 'argv', [str(SCRIPT), monitor.RECOVERY]):
            self.assertEqual(monitor.main(), 0)
            self.assertEqual(list(Path(temporary).iterdir()), [])
            self.assertEqual(monitor.main(), 0)
            self.assertEqual(Path(temporary, 'bron-backup-state').read_text(), f'{monitor.RECOVERY}\n')
            self.assertEqual(Path(temporary, 'output').read_text(), 'needed=true\n')
