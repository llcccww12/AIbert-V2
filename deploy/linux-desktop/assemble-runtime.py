"""Assemble one application layer from build outputs and tracked source only."""
import json
import shutil
import sys
from pathlib import Path

recipe = Path(__file__).resolve().parent
artifact, layer = map(Path, sys.argv[1:])
layer.mkdir(exist_ok=False)
shutil.copytree(artifact / 'aibert', layer / 'opt/aibert')

def install(source, destination, mode=0o644):
    out = layer / destination
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, out)
    out.chmod(mode)

for name, target in {
    'seccomp-launch.py': 'aibert-seccomp',
    'healthcheck.mjs': 'aibert-cloud-healthcheck.mjs',
}.items():
    install(recipe / 'runtime-support' / name, 'usr/local/bin/' + target, 0o755)
install(recipe / 'runtime-support/keyring-check.mjs', 'usr/local/lib/aibert/keyring-check.mjs', 0o755)
install(recipe / 'github-device-login.py', 'usr/local/lib/aibert/github-device-login.py', 0o755)
desktop = recipe / 'runtime-desktop-xfce'
install(artifact / 'plank/libplank.so.1.0.0', 'usr/lib/x86_64-linux-gnu/libplank.so.1.0.0')
shutil.copytree(artifact / 'plank/source', layer / 'usr/share/doc/aibert-plank/source')
for name in ['aibert-linux-desktop', 'aibert-dock-terminal', 'aibert-dock-chrome']:
    install(desktop / name, 'usr/local/bin/' + name, 0o755)
install(desktop / 'xfce-session', 'usr/local/lib/aibert/xfce-session', 0o755)
install(desktop / 'seccomp.json', 'usr/local/lib/aibert/seccomp.json')
for name in ['apply-appearance.py', 'apply-dock.py', 'apply-dock-apps.py']:
    install(desktop / name, 'usr/local/share/aibert/appearance/' + name)
skills = recipe / 'runtime-skills'
install(skills / 'apply-agent-skills.py', 'usr/local/share/aibert/agent-skills/apply-agent-skills.py')
agent_skills = sorted(skills.glob('*/SKILL.md'))
# The session tolerates a failing Skill step, so a lost Skill must fail here.
if not agent_skills: raise RuntimeError('MISSING_AGENT_SKILLS')
for skill in agent_skills:
    install(skill, 'usr/local/share/aibert/agent-skills/' + skill.parent.name + '/SKILL.md')
for name in ['com.aibert.cloud-terminal.desktop', 'com.aibert.cloud-chrome.desktop']:
    install(desktop / name, 'usr/share/applications/' + name)
install(desktop / 'aibert-cloud-chrome.helper.desktop', 'usr/share/xfce4/helpers/aibert-cloud-chrome.desktop')
install(desktop / 'helpers.rc', 'etc/xdg/xfce4/helpers.rc')
install(desktop / 'aibert-user-tools.sh', 'etc/profile.d/aibert-user-tools.sh')
install(recipe / 'runtime-support/chromium-compat', 'usr/bin/chromium', 0o755)
for name, target in {'claude': '/opt/aibert/resources/cloud-runtimes/claude/claude',
                     'codex': '/opt/aibert/resources/cloud-runtimes/codex/bin/codex'}.items():
    if not (layer / target.lstrip('/')).is_file(): raise RuntimeError('MISSING_AGENT:' + name)
    (layer / 'usr/local/bin' / name).symlink_to(target)
# Never inherit a build account's restrictive umask or setuid bits.
for file in layer.rglob('*'):
    if file.is_symlink(): continue
    file.chmod(0o755 if file.is_dir() or file.stat().st_mode & 0o111 else 0o644)
layer.chmod(0o755)
