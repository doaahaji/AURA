"""SADC dialogue inference ported from the emotion notebook; ALDG per segment."""
import io, math, re, time
import numpy as np
import torch
import soundfile as sf
import librosa
from transformers import pipeline, AutoFeatureExtractor, AutoModelForAudioXVector
from transformers.models.whisper.english_normalizer import EnglishTextNormalizer
from jiwer import process_words, process_characters
from aldg import segment_text
from backend.inference import DEFAULT_STRENGTH

class SADC:
    def __init__(self, owner):
        self.owner = owner
        self.engine = owner.engine
        # Keep auxiliary models on CPU to limit GPU memory; configurable if desired.
        import os
        dev = int(os.getenv('LONGCAT_QC_DEVICE', '-1'))
        self.asr = pipeline('automatic-speech-recognition', model='openai/whisper-base.en', device=dev)
        self.small = pipeline('automatic-speech-recognition', model='openai/whisper-small.en', device=dev)
        self.ctc = pipeline('automatic-speech-recognition', model='facebook/wav2vec2-base-960h', device=dev)
        self.sv_device = torch.device('cpu' if dev < 0 else f'cuda:{dev}')
        sv_id = 'microsoft/wavlm-base-plus-sv'
        self.fe = AutoFeatureExtractor.from_pretrained(sv_id)
        self.sv = AutoModelForAudioXVector.from_pretrained(sv_id).to(self.sv_device).eval()

    def generate(self, speakers, lines):
        owner, engine = self.owner, self.engine
        sr, device = engine.sr, self.sv_device
        asr, small, ctc, fe, sv = self.asr, self.small, self.ctc, self.fe, self.sv
        norm = EnglishTextNormalizer({})
        cfg = dict(wer_max=.05, sim_min=.80, margin_min=.05, guard_ms=60,
                   offsets_ms=[-120,-80,-40,0,40,80,120], max_retry=3, prefix='Here we go.')
        references = {}
        for s in speakers:
            wave, transcript, recognition = owner.prepare_reference(s['audio'], s['transcript'])
            rate = owner.speaker_rate(wave, sr, transcript, recognition)
            references[s['id']] = (wave, transcript, rate)
        def canonical(text):
            text=norm(text)
            for a,b in [('to day','today'),('week end','weekend'),('to morrow','tomorrow'),('to night','tonight')]:
                text=re.sub(r'\b'+a+r'\b',b,text)
            return text
        def normalized_metrics(target,hyp):
            a,b=canonical(target),canonical(hyp); x,y=a.split(),b.split(); w=process_words(a,b); ch=process_characters(a,b)
            return dict(wer=w.wer,cer=ch.cer,first_ok=bool(x and y and x[0]==y[0]),last_ok=bool(x and y and x[-1]==y[-1]),deletions=w.deletions,insertions=w.insertions,substitutions=w.substitutions,transcript=hyp)
        def dual(y,c):
            inp={'array':at16(y,sr),'sampling_rate':16000}
            return normalized_metrics(c['target_text'],asr(dict(inp))['text']),normalized_metrics(c['target_text'],ctc(dict(inp))['text'])
        def text_pass(m):
            return m['first_ok'] and m['last_ok'] and m['deletions']==0 and m['wer']<=cfg['wer_max']
        def energy(y,k):
            h=max(1,round(.008*sr)); z=y[max(0,k-h):min(len(y),k+h)]; return float(np.sqrt(np.mean(z*z))) if z.size else 1e9

        def read(p):
            y,r=sf.read(p,dtype='float32',always_2d=True); return y.mean(1),r
        @torch.no_grad()
        def emb(y,r):
            if r!=16000: y=librosa.resample(y,orig_sr=r,target_sr=16000)
            x={k:v.to(device) for k,v in fe(y,sampling_rate=16000,return_tensors='pt').items()}
            return torch.nn.functional.normalize(sv(**x).embeddings.float(),dim=-1)

        refs = {s:emb(r[0],sr) for s,r in references.items()}
        def sync():
            if engine.device.type == 'cuda': torch.cuda.synchronize(engine.device)
        def infer(c,seed,prefix=''):
            wave, transcript, rate = references[c['speaker']]
            text = (prefix+' '+c['target_text']).strip()
            seconds = max(.5, owner.estimate_duration(text,rate,engine.weights)+engine.duration_settings['pad_seconds'])
            old = engine.seed,engine.steps,engine.cfg,engine.guidance,engine.strength
            try:
                engine.seed,engine.steps,engine.cfg,engine.guidance = seed,16,4.0,'cfg'
                engine.strength = c['strength']
                y = engine.synthesize(text,wave,transcript,seconds,c['emotion'])
            finally:
                engine.seed,engine.steps,engine.cfg,engine.guidance,engine.strength = old
            if not y.size or not np.isfinite(y).all() or np.sqrt(np.mean(y*y))<=1e-5:
                raise RuntimeError('Invalid generated waveform')
            return y
        def similarities(e,bank): return {s:float((v*e).sum().item()) for s,v in bank.items()}
        def evaluate(y,c):
            e=emb(y,sr); scores=similarities(e,refs); s=c['speaker']; sim=scores[s]; margin=sim-max(v for k,v in scores.items() if k!=s)
            y16=librosa.resample(y,orig_sr=sr,target_sr=16000) if sr!=16000 else y
            text=asr({'array':y16,'sampling_rate':16000})['text']; w=process_words(norm(c['target_text']),norm(text)); ch=process_characters(norm(c['target_text']),norm(text))
            expected=norm(c['target_text']).split(); actual=norm(text).split()
            first_ok=bool(expected and actual and expected[0]==actual[0]); last_ok=bool(expected and actual and expected[-1]==actual[-1])
            identity_ok=sim>=cfg['sim_min'] and margin>=cfg['margin_min']
            good=identity_ok and first_ok and last_ok and w.deletions==0 and w.wer<=cfg['wer_max']
            return dict(first_ok=first_ok,last_ok=last_ok,deletions=w.deletions,identity_ok=identity_ok,wer=w.wer,cer=ch.cer,transcript=text,sim=sim,margin=margin,accepted=good,score=sim+margin-0.5*w.wer,word_errors=w.substitutions+w.deletions+w.insertions,word_count=w.hits+w.substitutions+w.deletions)

        def at16(y,r): return librosa.resample(y,orig_sr=r,target_sr=16000) if r!=16000 else y
        def text_metrics(expected,text):
            a,b=norm(expected),norm(text); x,y=a.split(),b.split(); w=process_words(a,b); ch=process_characters(a,b)
            return dict(transcript=text,wer=w.wer,cer=ch.cer,first_ok=bool(x and y and x[0]==y[0]),last_ok=bool(x and y and x[-1]==y[-1]),deletions=w.deletions,insertions=w.insertions,substitutions=w.substitutions)
        def timed_words(y):
            result=asr({'array':at16(y,sr),'sampling_rate':16000},return_timestamps='word')
            words=[]
            for chunk in result.get('chunks',[]):
                start,end=chunk.get('timestamp',(None,None))
                if start is None or end is None or not np.isfinite([start,end]).all(): continue
                if end<=start: continue
                for token in norm(chunk['text']).split(): words.append((token,float(start),float(end)))
            return result['text'],words

        def align_cut(y, target, prefix):
            text,words=timed_words(y)
            goal=norm(target).split(); got=[w[0] for w in words]
            if not goal: return None,dict(raw_transcript=text,align_status='empty_target')
            # Require a unique exact initial anchor (up to three words), and a plausible position.
            k=min(3,len(goal)); matches=[i for i in range(len(got)-k+1) if got[i:i+k]==goal[:k]]
            info=dict(raw_transcript=text,anchor=' '.join(goal[:k]),anchor_matches=len(matches))
            if len(matches)!=1: return None,dict(info,align_status='missing_or_ambiguous_anchor')
            i=matches[0]; start=words[i][1]
            if i>len(norm(prefix).split())+4 or start>5.0: return None,dict(info,align_status='implausible_anchor')
            if i==0:
                # No preceding word recognized; leave waveform intact, check again with ASR2.
                cut=0.0
            else:
                end=words[i-1][2]
                if end>start or (words[i-1][1]==start): return None,dict(info,align_status='overlapping_timestamps')
                cut=max(end,start-cfg['guard_ms']/1000)
            sample=int(round(cut*sr))
            if sample<0 or sample>=len(y)-sr//5: return None,dict(info,align_status='invalid_cut')
            return y[sample:].copy(),dict(info,align_status='aligned' if i else 'no_recognized_prefix',cut_seconds=sample/sr,removed_words=' '.join(got[:i]),anchor_seconds=start)


        # APR selection only uses Whisper; Wav2Vec2 is reserved for evaluation.
        def apr(y,c,prefix):
            fixed,info=align_cut(y,c['target_text'],prefix)
            if fixed is None: return None,info,[]
            anchor=info['anchor_seconds']; base=info['cut_seconds']; raw_text,words=timed_words(y)
            # Candidate points surrounding the estimated onset; limited to ±120 ms.
            offsets=cfg['offsets_ms']; times=sorted(set([base]+[max(0.,anchor+d/1000) for d in offsets]))
            results=[]; best=None
            for cut in times:
                ix=round(cut*sr)
                if ix>=len(y)-sr//5: continue
                z=y[ix:].copy()
                text=asr({'array':at16(z,sr),'sampling_rate':16000})['text']; m=text_metrics(c['target_text'],text)
                # Prioritize an intact first word, then fewest edits, then closeness to fixed cut.
                rank=(not m['first_ok'],m['deletions']+m['insertions']+m['substitutions'],m['cer'],abs(ix/sr-base))
                results.append(dict(cut_seconds=ix/sr,**m,rank=list(rank)))
                if best is None or rank<best[0]: best=(rank,z,ix/sr,m)
            if best is None: return None,dict(info,align_status='no_candidate'),results
            return best[1],dict(info,cut_seconds=best[2],fixed_cut_seconds=base,align_status='apr_selected',selection_first_ok=best[3]['first_ok']),results


        # V4: keep the coarse APR output if dual checks pass. Otherwise fine search.
        def attempt4(c,seed,prefix):
            sync(); t=time.perf_counter(); raw=infer(c,seed,prefix); sync(); gen=time.perf_counter()-t
            t=time.perf_counter(); z,info,coarse=apr(raw,c,prefix); logs=[]
            if z is None: return None,dict(info,accepted=False,gen_seconds=gen,qc_seconds=time.perf_counter()-t),raw,logs
            k0=round(info['cut_seconds']*sr); e0=emb(z,sr); base=evaluate(z,c); a,b=dual(z,c)
            def verdict(a,b,ev): return bool(text_pass(a) and text_pass(b) and ev['identity_ok'])
            def pack(ev,a,b,k):
                return dict(ev,**{'dual_w_'+key:v for key,v in a.items()},**{'dual_c_'+key:v for key,v in b.items()},accepted_v4=verdict(a,b,ev),cut_seconds=k/sr)
            # Preserve a valid coarse candidate without any extra cutting.
            initial=pack(base,a,b,k0); candidates=[(z,initial)]
            logs.append(dict(cut_seconds=k0/sr,stage='coarse',**{k:v for k,v in initial.items() if k!='cut_seconds'}))
            if not initial['accepted_v4']:
                grid=range(max(0,k0-round(.08*sr)),min(len(raw)-round(.25*sr),k0+round(.30*sr))+1,max(1,round(.02*sr)))
                fine=range(max(0,k0-round(.08*sr)),min(len(raw)-round(.25*sr),k0+round(.30*sr))+1,max(1,round(.01*sr)))
                ks=set(grid)|set(sorted(fine,key=lambda k:energy(raw,k))[:5]); ks.discard(k0)
                for k in sorted(ks):
                    q=raw[k:].copy(); wa,cb=dual(q,c)
                    # Only calculate expensive speaker embeddings on text-admissible candidates.
                    if not (text_pass(wa) and text_pass(cb)):
                        logs.append(dict(cut_seconds=k/sr,stage='fine',accepted_v4=False,w=wa,c=cb)); continue
                    ev=evaluate(q,c); rec=pack(ev,wa,cb,k)
                    rec['sim_to_coarse']=float((emb(q,sr)*e0).sum().item())
                    rec['accepted_v4']=bool(rec['accepted_v4'] and rec['sim_to_coarse']>=.95 and ev['sim']>=base['sim']-.02)
                    rec['energy']=energy(raw,k); logs.append(dict(stage='fine',**rec))
                    if rec['accepted_v4']: candidates.append((q,rec))
            def choose(item):
                ev=item[1]; return (ev['accepted_v4'],-ev['dual_w_wer']-ev['dual_c_wer'],-abs(ev['cut_seconds']-k0/sr),-ev.get('energy',0.))
            y,ev=max(candidates,key=choose); sync()
            ev.update(accepted=ev['accepted_v4'],gen_seconds=gen,qc_seconds=time.perf_counter()-t,duration=len(y)/sr,prefix=prefix)
            return y,ev,raw,logs

        def rank(ev):
            return (ev['accepted'],ev['identity_ok'],ev['first_ok']+ev['last_ok'],-ev['deletions'],-ev['wer'],ev['sim'])
        def attempt(c,seed,prefix=''):
            sync(); t=time.perf_counter(); y=infer(c,seed,prefix); sync(); gen=time.perf_counter()-t
            t=time.perf_counter(); info={}; cc=[]; raw=y
            if prefix:
                z,info,cc=apr(y,c,prefix)
                if z is None: return None,dict(info,accepted=False,gen_seconds=gen,qc_seconds=time.perf_counter()-t),raw,cc
                y=z
            ev=evaluate(y,c); sync(); ev.update(info,gen_seconds=gen,qc_seconds=time.perf_counter()-t,duration=len(y)/sr)
            return y,ev,raw,cc
        # V4.1 third recognizer; no changes to V4 decisions.
        def small_check(y,c):
            return normalized_metrics(c['target_text'],small({'array':at16(y,sr),'sampling_rate':16000})['text'])
        def triple(y,c,ev):
            a,b=dual(y,c); d=small_check(y,c)
            # All three must agree on the initial and final words and meet the text threshold.
            ok=bool(ev['identity_ok'] and all(text_pass(m) for m in (a,b,d)))
            return dict(ev,**{'triple_'+prefix+'_'+k:v for prefix,m in [('w',a),('c',b),('s',d)] for k,v in m.items()},accepted=ok)
        def rank41(ev):
            return (ev['accepted'],ev['identity_ok'],sum(ev['triple_'+m+'_first_ok'] for m in ('w','c','s')), -sum(ev['triple_'+m+'_wer'] for m in ('w','c','s')),ev['sim'])
        def attempt41(c,seed,prefix):
            sync(); t=time.perf_counter(); raw=infer(c,seed,prefix); sync(); gen=time.perf_counter()-t
            t=time.perf_counter(); z,info,_=apr(raw,c,prefix); logs=[]
            if z is None: return None,dict(info,accepted=False,gen_seconds=gen,qc_seconds=time.perf_counter()-t),raw,logs
            k0=round(info['cut_seconds']*sr); e0=emb(z,sr); base=evaluate(z,c)
            initial=triple(z,c,base); initial.update(cut_seconds=k0/sr,energy=energy(raw,k0))
            candidates=[(z,initial)]; logs.append(dict(initial,stage='coarse'))
            if not initial['accepted']:
                lo=max(0,k0-round(.08*sr)); hi=min(len(raw)-round(.25*sr),k0+round(.30*sr))
                grid=range(lo,hi+1,max(1,round(.02*sr))); fine=range(lo,hi+1,max(1,round(.01*sr)))
                ks=set(grid)|set(sorted(fine,key=lambda k:energy(raw,k))[:5]); ks.discard(k0)
                for k in sorted(ks):
                    q=raw[k:].copy(); wa,cb=dual(q,c)
                    if not (text_pass(wa) and text_pass(cb)):
                        logs.append(dict(cut_seconds=k/sr,accepted=False,stage='fine',w=wa,c=cb)); continue
                    sm=small_check(q,c)
                    if not text_pass(sm):
                        logs.append(dict(cut_seconds=k/sr,accepted=False,stage='fine',w=wa,c=cb,s=sm)); continue
                    ev=evaluate(q,c); sim0=float((emb(q,sr)*e0).sum().item())
                    ok=bool(ev['identity_ok'] and sim0>=.95 and ev['sim']>=base['sim']-.02)
                    rec=dict(ev,**{'triple_'+p+'_'+key:v for p,m in [('w',wa),('c',cb),('s',sm)] for key,v in m.items()},accepted=ok,cut_seconds=k/sr,energy=energy(raw,k),sim_to_coarse=sim0)
                    logs.append(dict(rec,stage='fine'))
                    if ok: candidates.append((q,rec))
            # Preserve a valid candidate; among alternatives use text fidelity and closeness to original onset.
            y,ev=max(candidates,key=lambda x:(rank41(x[1])[:-1],-abs(x[1]['cut_seconds']-k0/sr),-x[1]['energy'],x[1]['sim']))
            sync(); ev.update(gen_seconds=gen,qc_seconds=time.perf_counter()-t,duration=len(y)/sr,prefix=prefix)
            return y,ev,raw,logs

        def quiet_edges(y,sr):
            h=max(1,round(.01*sr)); limit=min(len(y)//2,round(.8*sr)); threshold=min(.006,max(.0003,.05*float(np.sqrt(np.mean(y*y)))))
            def count(z):
                k=0
                while k+h<=limit and np.sqrt(np.mean(z[k:k+h]**2))<=threshold: k+=h
                return k
            return count(y),count(y[::-1])
        def smooth(y,sr):
            y=y.copy(); a,b=quiet_edges(y,sr); f=round(.005*sr)
            if a>=f: y[:f]*=np.linspace(0,1,f,dtype=np.float32)
            if b>=f: y[-f:]*=np.linspace(1,0,f,dtype=np.float32)
            # Bounded gain, active RMS proxy, never clip. No compression or pitch change.
            active=y[np.abs(y)>.01]; rms=float(np.sqrt(np.mean(active**2))) if active.size else 0
            gain=np.clip(.10/max(rms,1e-6),10**(-3/20),10**(3/20)); gain=min(gain,.98/max(float(np.max(np.abs(y))),1e-6))
            return y*gain,a/sr,b/sr,float(gain)
        def gap_target(prev,cur):
            t=cur['target_text'].lower(); p=prev['target_text']
            if t.startswith(('well,','let me think','actually,')): return .65
            if len(t.split())<=4: return .35
            if p.endswith('?'): return .50
            return .45


        def generate_segment(c,seed):
            v4=[]; logs4=[]; total4=0.
            prefixes=[cfg['prefix'],'Let us begin.','I am ready.',cfg['prefix']]
            for j in range(1+cfg['max_retry']):
                pref=prefixes[j%len(prefixes)]
                y4,e4,raw4,cuts4=attempt4(c,seed+j,pref); total4+=e4['gen_seconds']+e4['qc_seconds']
                logs4.append(dict(attempt=j,seed=seed+j,prefix=pref,metrics=e4,cuts=cuts4))
                if y4 is not None: v4.append((y4,e4))
                if e4['accepted']: break
            fallback4=not v4
            if fallback4:
                # Explicit unprefixed fallback; evaluate with both recognizers, never silently accept.
                y4,e4,_,_=attempt(c,seed+999); t4=time.perf_counter(); wa,cb=dual(y4,c)
                e4.update(accepted=bool(e4['identity_ok'] and text_pass(wa) and text_pass(cb)),dual_w_wer=wa['wer'],dual_c_wer=cb['wer']); total4+=e4['gen_seconds']+e4['qc_seconds']+time.perf_counter()-t4; v4=[(y4,e4)]
            best4=max(v4,key=lambda a:(a[1]['accepted'],a[1]['identity_ok'],-a[1].get('dual_w_wer',1)-a[1].get('dual_c_wer',1),a[1]['sim']))
            # V4.1 is a cascade on top of V4: keep existing audio if triple check passes.
            t41=time.perf_counter(); y0,ev0=best4; check=triple(y0,c,ev0)
            sync(); total41=total4+time.perf_counter()-t41; logs41=[]; fallback41=False
            v41=[(y0,check)]; preserved=bool(check['accepted']); retries41=0
            if not preserved:
                # First retry the selected generation's seed/prefix when available; then alternate prefixes.
                selected=next((l for l in logs4 if l['metrics'] is ev0),None)
                plan=[(selected['seed'],selected['prefix'])] if selected else [(seed,cfg['prefix'])]
                plan += [(seed+1001,'Let us begin.'),(seed+1002,'I am ready.'),(seed+1003,cfg['prefix'])]
                for j,(sd,pref) in enumerate(plan):
                    y41,e41,raw41,cuts41=attempt41(c,sd,pref); retries41+=1
                    total41+=e41['gen_seconds']+e41['qc_seconds']
                    logs41.append(dict(attempt=j,seed=sd,prefix=pref,metrics=e41,cuts=cuts41))
                    if y41 is not None: v41.append((y41,e41))
                    if e41['accepted']: break
            best41=max(v41,key=lambda x:rank41(x[1]))
            return best41[0],best41[1],len(logs4)+int(fallback4)+retries41

        # ALDG splits only when needed; reserve time for every possible TPC prefix.
        segments=[]; reports=[]
        for i,line in enumerate(lines):
            wave, transcript, rate = references[line['speaker']]
            predict=lambda t: owner.estimate_duration(t,rate,engine.weights)
            pad=engine.duration_settings['pad_seconds']
            free=(engine.max_frames-engine.prompt_frames(wave)-1)*engine.hop/sr
            reserve=max(predict(p) for p in ('Here we go.','Let us begin.','I am ready.'))+1.0
            limit=min(engine.duration_settings['segment_seconds'],free-pad-reserve)
            if limit<=0: raise ValueError('Reference fills the generation window.')
            chunks=segment_text(line['target_text'],predict,limit)
            if not chunks: raise ValueError('Empty dialogue line.')
            if len(segments)+len(chunks)>120: raise ValueError('Dialogue exceeds the configured 120-segment limit.')
            for j,chunk in enumerate(chunks):
                c=dict(line,target_text=chunk,strength=line['strength'] or DEFAULT_STRENGTH.get(line['emotion'],2.0))
                y,ev,attempts=generate_segment(c,1024+len(segments)*101)
                z,a,b,g=smooth(y,sr)
                segments.append((c,z,a,b,i))
                reports.append(dict(line=i+1,segment=j+1,speaker=c['speaker'],emotion=c['emotion'],text=chunk,
                                    needs_review=not ev['accepted'],similarity=float(ev['sim']),
                                    wer=float(ev['triple_w_wer']),attempts=attempts))
        parts=[]
        for k,(c,z,a,b,i) in enumerate(segments):
            parts.append(z)
            if k+1<len(segments):
                nxt,_,na,_,ni=segments[k+1]
                gap=.20 if ni==i else gap_target(c,nxt)
                parts.append(np.zeros(round(max(0.,gap-b-na)*sr),np.float32))
        result=np.concatenate(parts)
        output=io.BytesIO(); sf.write(output,result,sr,format='WAV',subtype='PCM_16')
        return output.getvalue(),dict(route='sadc_v5b_aldg',segments=len(segments),duration_seconds=round(len(result)/sr,3),
            needs_review=any(r['needs_review'] for r in reports),turns=reports)
