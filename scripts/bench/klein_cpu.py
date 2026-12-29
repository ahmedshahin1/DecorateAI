"""Benchmark runner: the same FLUX.2-klein-4B model the app uses online, on this computer's processor. Free, no limits, 4-5 min per picture.
For developers only; the app never needs it.

  python3 -m venv venv && venv/bin/pip install torch diffusers transformers accelerate
  put black-forest-labs/FLUX.2-klein-4B (Apache-2.0, about 16 GB) into ./model next to this file, or set KLEIN_DIR
  venv/bin/python klein_cpu.py jobs.json

jobs: [{id, images: [paths], prompt, width, height, seed, out}] (written by jobs.py and repair.ts).
Two stages to fit 16 GB of memory: all prompts first, then the pictures. Pictures that exist are skipped."""
import sys, json, time, gc, os, torch
from PIL import Image
from diffusers import Flux2KleinPipeline, Flux2Transformer2DModel
D=os.environ.get('KLEIN_DIR') or os.path.join(os.path.dirname(os.path.abspath(__file__)),'model'); torch.set_num_threads(4)
jobs=[j for j in json.load(open(sys.argv[1])) if not os.path.exists(j['out'])]
if not jobs: sys.exit(print('nothing to do'))
t=time.time(); emb={}
cache=D.rstrip('/')+'-prompts'; os.makedirs(cache,exist_ok=True)
import hashlib
key=lambda p: os.path.join(cache,hashlib.sha1(p.encode()).hexdigest()+'.pt')
need=[p for p in dict.fromkeys(j['prompt'] for j in jobs) if not os.path.exists(key(p))]
if need:
    pipe=Flux2KleinPipeline.from_pretrained(D,transformer=None,vae=None,torch_dtype=torch.bfloat16)
    with torch.inference_mode():
        for p in need: e,_=pipe.encode_prompt(p,device='cpu'); torch.save(e,key(p))
    del pipe; gc.collect(); print(f'encoded {len(need)} prompts {time.time()-t:.0f}s',flush=True)
t=time.time()
pipe=Flux2KleinPipeline.from_pretrained(D,text_encoder=None,tokenizer=None,torch_dtype=torch.bfloat16); print(f'loaded {time.time()-t:.0f}s',flush=True)
pipe.set_progress_bar_config(disable=True)
for j in jobs:
    t=time.time(); steps=[]
    ims=[Image.open(p).convert('RGB') for p in j['images']]
    with torch.inference_mode():
        r=pipe(image=ims,prompt_embeds=torch.load(key(j['prompt'])),width=j['width'],height=j['height'],num_inference_steps=4,guidance_scale=1.0,generator=torch.Generator().manual_seed(j['seed']),callback_on_step_end=lambda p,i,ts,k:(steps.append(time.time()-t),k)[1]).images[0]
    r.save(j['out'],quality=93); print(f"done {j['id']} {time.time()-t:.0f}s steps {[round(x) for x in steps]}",flush=True)
print('ALL DONE',flush=True)
