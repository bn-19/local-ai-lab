"""Download the pinned, reviewed model; does not execute repository code."""
import os, pathlib, json, argparse
root=pathlib.Path(__file__).resolve().parent.parent
os.environ['HF_HOME']=str(root/'.local-lab/huggingface')
from huggingface_hub import snapshot_download
from tqdm.auto import tqdm


class TransferProgress(tqdm):
    """Forward measured network bytes from the pinned Hub client to the Mac app."""
    def __init__(self, *args, **kwargs):
        self.transfer = kwargs.get('desc') == 'Downloading bytes'
        self.last_reported = 0
        kwargs['disable'] = not self.transfer
        super().__init__(*args, **kwargs)

    def display(self, *args, **kwargs):
        pass  # This worker has no terminal.

    def update(self, n=1):
        result = super().update(n)
        if self.transfer and self.n - self.last_reported >= 50_000_000:
            self.last_reported = int(self.n)
            print(f'download-bytes {self.last_reported}', flush=True)
        return result


repo='mlx-community/Qwen3-4B-4bit'
revision='4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25'
dest=root/'.local-lab/models/qwen3-4b-mlx'
parser = argparse.ArgumentParser()
parser.add_argument('--metadata-only', action='store_true')
args = parser.parse_args()
patterns = ['*.json', '*.jinja', '*.txt', '*.model', 'README.md']
if not args.metadata_only:
    patterns.append('*.safetensors')
snapshot_download(repo, revision=revision, local_dir=str(dest), tqdm_class=TransferProgress, allow_patterns=patterns)
if args.metadata_only:
    print('Downloaded model configuration')
else:
    manifest=root/'.local-lab/finetune/model.json'
    manifest.parent.mkdir(parents=True,exist_ok=True)
    manifest.write_text(json.dumps({'repository':repo,'revision':revision,'path':str(dest.relative_to(root))}))
    print('MLX training model ready')
