#!/usr/bin/env python3
"""Decide whether the availability workflow should write a backup notice marker."""

from contextlib import closing
from datetime import datetime
import http.client
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlencode


INCIDENT = 'bron-backup-alert-v1'
RECOVERY = 'bron-backup-recovery-v1'
MAX_RESPONSE = 1024 * 1024


def latest_marker(connection, repository, repository_id, token, name):
    latest = None
    page = 1
    while True:
        query = urlencode({'name': name, 'per_page': 100, 'page': page})
        connection.request('GET', f'/repos/{repository}/actions/artifacts?{query}', headers={
            'Accept': 'application/vnd.github+json', 'Authorization': f'Bearer {token}',
            'User-Agent': 'Bron-availability', 'X-GitHub-Api-Version': '2022-11-28',
        })
        response = connection.getresponse()
        raw = response.read(MAX_RESPONSE + 1)
        if response.status != 200 or len(raw) > MAX_RESPONSE:
            raise RuntimeError('Invalid Actions response')
        for artifact in json.loads(raw)['artifacts']:
            run = artifact.get('workflow_run') or {}
            if (artifact['name'] != name or artifact['expired'] is not False
                    or run.get('repository_id') != repository_id
                    or run.get('head_repository_id') != repository_id or run.get('head_branch') != 'main'):
                continue
            marker = (datetime.fromisoformat(artifact['created_at']), artifact['id'])
            latest = max(latest, marker) if latest else marker
        if 'rel="next"' not in response.getheader('Link', ''):
            return latest
        page += 1


def marker_needed(kind, incident, recovery):
    open_incident = incident is not None and (recovery is None or incident > recovery)
    return open_incident if kind == RECOVERY else not open_incident


def main():
    try:
        kind, = sys.argv[1:]
        repository = os.environ['GITHUB_REPOSITORY']
        repository_id = int(os.environ['GITHUB_REPOSITORY_ID'])
        token = os.environ['GITHUB_TOKEN']
        if kind not in (INCIDENT, RECOVERY) or not re.fullmatch(r'[\w.-]+/[\w.-]+', repository) or not token:
            raise ValueError('Invalid Actions configuration')
        with closing(http.client.HTTPSConnection('api.github.com', timeout=10)) as connection:
            incident = latest_marker(connection, repository, repository_id, token, INCIDENT)
            recovery = latest_marker(connection, repository, repository_id, token, RECOVERY)
        if marker_needed(kind, incident, recovery):
            Path(os.environ['RUNNER_TEMP'], 'bron-backup-state').write_text(f'{kind}\n', encoding='utf-8')
            with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
                output.write('needed=true\n')
        return 0
    except Exception:
        print('BACKUP_TELEGRAM_STATE_UNAVAILABLE')
        return 1


if __name__ == '__main__':
    sys.exit(main())
