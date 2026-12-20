"""
Publishes the website to a FREE Hugging Face Space (Docker SDK).

  HF_TOKEN=hf_xxx python deploy/hf-space/deploy.py [space-name]

The token needs "write" access (huggingface.co/settings/tokens). The Space builds the Dockerfile
itself on Hugging Face's free CPU hardware. Nothing here costs money.

Server-side AI credential (owner only, set once): the Space gets the secret HF_TOKEN (HF_RUNTIME_TOKEN if given,
a "read" token, else the deploy token) and the variable ONLINE_AI=on. The token lives only in the Space's encrypted
secrets and is read by the server; it is never in the repository, the browser or the desktop installer. End users
need no account, token or setup.
"""
import os
import sys

from huggingface_hub import HfApi

name = sys.argv[1] if len(sys.argv) > 1 else "decorate-ai"
api = HfApi(token=os.environ.get("HF_TOKEN"))
user = api.whoami()["name"]
repo_id = f"{user}/{name}"
api.create_repo(repo_id, repo_type="space", space_sdk="docker", exist_ok=True)
root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
api.upload_folder(
    repo_id=repo_id,
    repo_type="space",
    folder_path=root,
    commit_message="Deploy Decorate AI",
    ignore_patterns=["node_modules/**", ".next/**", ".data/**", "data/**", "storage/**", "dist/**", "desktop/stage/**", "desktop/shell-stage/**",
                     "desktop/release/**", "test-results/**", "playwright-report/**", ".env", ".env.*", ".git/**", "README.md", "*.tsbuildinfo"],
)
api.upload_file(repo_id=repo_id, repo_type="space", path_or_fileobj=os.path.join(root, "deploy", "hf-space", "README.md"), path_in_repo="README.md")
runtime_token = os.environ.get("HF_RUNTIME_TOKEN") or os.environ.get("HF_TOKEN")
if runtime_token:
    api.add_space_secret(repo_id, "HF_TOKEN", runtime_token)
api.add_space_variable(repo_id, "ONLINE_AI", "on")
print(f"Deployed: https://huggingface.co/spaces/{repo_id}  (app: https://{user.lower()}-{name}.hf.space)")
