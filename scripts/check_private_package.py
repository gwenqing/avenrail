"""Fail closed on non-private packages; never modify package visibility."""
import json
import os
import re
import sys
import urllib.error
import urllib.request

mode, name = sys.argv[1:]
assert mode in ('before', 'after')
assert re.fullmatch(r'avenrail-cli-probe-20261118', name)
request = urllib.request.Request(
    'https://api.github.com/users/gwenqing/packages/container/' + name,
    headers={'Authorization': 'Bearer ' + os.environ['GH_TOKEN'],
             'Accept': 'application/vnd.github+json',
             'X-GitHub-Api-Version': '2022-11-28'})
try:
    with urllib.request.urlopen(request, timeout=30) as response:
        package = json.load(response)
except urllib.error.HTTPError as error:
    if error.code == 404 and mode == 'before':
        print('Destination not found; personal new packages default private.')
        sys.exit(0)
    raise SystemExit('Package visibility verification blocked: HTTP ' + str(error.code))
if package.get('visibility') != 'private':
    raise SystemExit('Refusing non-private package; visibility was not modified.')
print('Destination package visibility verified private.')
