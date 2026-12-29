"""Jobs for klein_cpu.py: jobs.py BENCH_DIR MODES CASES SEEDS OUT.json   (lists separated by commas)
modes: M0 = prompt only (the app before layout guidance), G1 = layout guide + product photos (the app now), G0 = guide only, R1 = room + guide + photos"""
import json,sys,os
from PIL import Image
D,modes,cases,seeds,out=sys.argv[1],sys.argv[2].split(','),sys.argv[3].split(','),[int(x) for x in sys.argv[4].split(',')],sys.argv[5]
W={'pendant_light':'pendant light','side_table':'side table','coffee_table':'coffee table','floor_lamp':'floor lamp','table_lamp':'table lamp','wall_light':'wall light'}
def small(p,m):
    q=p.replace('.jpg',f'-{m}.jpg')
    if not os.path.exists(q):
        im=Image.open(p).convert('RGB'); im.thumbnail((m,m)); im.save(q,quality=92)
    return q
def where(r,Wd,H,mount):
    cx=(r['x']+r['w']/2)/Wd; s='on the left' if cx<.36 else 'on the right' if cx>.64 else 'in the centre'
    return s
jobs=[]
for c in cases:
    d=os.path.join(D,c); j=json.load(open(d+'/case.json')); w,h=j['size']['width'],j['size']['height']
    P={p['key']:p for p in j['products']}; n=sum(i['placed'] for i in j['plan'])
    for m in modes:
        refs=[small(f"{d}/ref-{i['key']}.jpg",384) for i in j['plan'] if i['placed']]
        off=2 if m!='R1' else 3
        L=[]
        for k,i in enumerate([i for i in j['plan'] if i['placed']]):
            word=W.get(i['role'],i['role'].replace('_',' ')); q=i['placed']
            L.append(f"{q} {P[i['key']]['name']} ({word}{'s' if q>1 else ''}, {', '.join(sorted(set(where(x['rect'],w,h,x['mount']) for x in i['instances'])))}){f' = image {k+off}' if m!='G0' else ''}")
        if m=='G1' or m=='G0':
            prompt=(f"Image 1 is a photo of a room where flat product cut-outs were pasted to show the layout. Turn it into one realistic interior photograph. "
              f"Each pasted cut-out becomes a real solid object in exactly the same place and at exactly the same size as in image 1: {'; '.join(L)}. "
              +("Copy each product's exact design, shape, material and colour from its reference image. " if m=='G1' else "Keep each product's exact design, shape, material and colour. ")
              +f"There are exactly {n} products in total, each one fully visible. Give them true volume, correct perspective, natural light from the room and soft contact shadows on the floor; remove white edges and cut-out borders. "
              f"Keep the room itself unchanged: same walls, windows, doors, ceiling, floor and camera angle. Do not add any other furniture, rug, plant, artwork or object. All surfaces stay empty.")
            ims=[d+'/guide.jpg']+(refs if m=='G1' else [])
            if m=='G1' and 'g1' in j:  # the prompt the app itself sends
                prompt=j['g1']['prompt']; ims=[d+'/guide.jpg']+[small(f"{d}/ref-{k}.jpg",384) for k in j['g1']['refs']]
        elif m=='R1':
            prompt=(f"Image 1 is a photo of an empty room. Image 2 is the layout plan: the same room with product cut-outs at their exact positions and sizes. Furnish the room of image 1 exactly as planned in image 2: {'; '.join(L)}. "
              f"Copy each product's exact design, shape, material and colour from its reference image; put it in the same place and at the same size as in image 2. There are exactly {n} products in total, each one fully visible. "
              f"Real solid objects with true volume, correct perspective, natural light and soft contact shadows. Keep the room unchanged: same walls, windows, doors, ceiling, floor and camera angle. Do not add any other furniture, rug, plant, artwork or object. All surfaces stay empty.")
            ims=[d+'/room.jpg',d+'/guide.jpg']+refs
        elif m=='M0':
            prompt=j['m0']['prompt']; ims=[d+'/room.jpg']+[small(f"{d}/ref-{k}.jpg",384) for k in j['m0']['refs']]
        else: raise SystemExit('mode')
        for s in seeds: jobs.append(dict(id=f'{c}-{m}-s{s}',images=ims,prompt=prompt,width=w,height=h,seed=s,out=f'{D}/{c}/out-{m}-s{s}.jpg'))
json.dump(jobs,open(out,'w'),indent=1); print(len(jobs)); print(jobs[0]['prompt'])
