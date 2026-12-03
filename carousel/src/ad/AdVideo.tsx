import React from 'react';
import {AbsoluteFill, Img, Sequence, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {C, FONT} from '../theme';

// 쿠파용 짧은 세로 영상 (1080x1920). '광고' 표시는 처음부터 끝까지 잘 보이게 고정.
export type AdVideoProps = {
  account: string;
  hookSmall: string;
  hookBig: string;
  scene: string[];
  photo: string;
  productLine: string;
  tips: string[];
  end: string;
};

const pop = (frame: number, fps: number, delay = 0) => spring({frame: frame - delay, fps, config: {damping: 14, stiffness: 160}});

const AdBadge: React.FC = () => (
  <div style={{position: 'absolute', top: 70, right: 60, zIndex: 10, background: 'rgba(18,18,18,0.82)', color: '#fff', fontSize: 46, fontWeight: 800, padding: '14px 30px', borderRadius: 18, letterSpacing: 2}}>광고</div>
);

const Hook: React.FC<{small: string; big: string}> = ({small, big}) => {
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const s1 = pop(f, fps, 0), s2 = pop(f, fps, 8);
  return (
    <AbsoluteFill style={{justifyContent: 'center', padding: '0 80px'}}>
      <div style={{fontSize: 76, fontWeight: 800, color: C.ink, opacity: s1, transform: `translateY(${(1 - s1) * 40}px)`}}>{small}</div>
      <div style={{fontSize: 150, fontWeight: 900, lineHeight: 1.15, letterSpacing: -5, color: C.ink, marginTop: 20, opacity: s2, transform: `scale(${0.85 + s2 * 0.15})`, transformOrigin: 'left center', whiteSpace: 'pre-line'}}>
        <span style={{background: `linear-gradient(transparent 60%, ${C.accentSoft} 60%)`}}>{big}</span>
      </div>
    </AbsoluteFill>
  );
};

const Scene: React.FC<{lines: string[]}> = ({lines}) => {
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  return (
    <AbsoluteFill style={{justifyContent: 'center', padding: '0 80px'}}>
      {lines.map((l, i) => {
        const s = pop(f, fps, i * 14);
        return <div key={i} style={{fontSize: 84, fontWeight: 800, lineHeight: 1.45, color: i === lines.length - 1 ? C.accent : C.ink, opacity: s, transform: `translateX(${(1 - s) * -60}px)`}}>{l}</div>;
      })}
    </AbsoluteFill>
  );
};

const Product: React.FC<{photo: string; line: string; tips: string[]}> = ({photo, line, tips}) => {
  const f = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const s = pop(f, fps, 0);
  const zoom = interpolate(f, [0, durationInFrames], [1.0, 1.08]);
  return (
    <AbsoluteFill style={{alignItems: 'center', paddingTop: 230}}>
      <div style={{width: 880, height: 880, borderRadius: 48, overflow: 'hidden', background: '#fff', boxShadow: '0 30px 80px rgba(0,0,0,0.12)', opacity: s, transform: `translateY(${(1 - s) * 60}px)`}}>
        <Img src={staticFile(photo)} style={{width: '100%', height: '100%', objectFit: 'contain', transform: `scale(${zoom})`}} />
      </div>
      <div style={{marginTop: 60, fontSize: 64, fontWeight: 900, color: C.ink, textAlign: 'center', padding: '0 70px', lineHeight: 1.3, opacity: pop(f, fps, 10)}}>{line}</div>
      <div style={{display: 'flex', gap: 18, marginTop: 44, flexWrap: 'wrap', justifyContent: 'center', padding: '0 60px'}}>
        {tips.map((t, i) => {
          const ts = pop(f, fps, 20 + i * 8);
          return <div key={i} style={{fontSize: 44, fontWeight: 800, color: '#fff', background: C.accent, borderRadius: 999, padding: '16px 32px', opacity: ts, transform: `scale(${0.8 + ts * 0.2})`}}>{t}</div>;
        })}
      </div>
    </AbsoluteFill>
  );
};

const End: React.FC<{text: string; account: string}> = ({text, account}) => {
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const s = pop(f, fps, 0);
  return (
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center'}}>
      <div style={{fontSize: 96, fontWeight: 900, color: C.ink, textAlign: 'center', lineHeight: 1.3, whiteSpace: 'pre-line', opacity: s, transform: `scale(${0.9 + s * 0.1})`}}>{text}</div>
      <div style={{marginTop: 60, fontSize: 48, fontWeight: 700, color: C.muted, opacity: pop(f, fps, 10)}}>@{account}</div>
    </AbsoluteFill>
  );
};

export const AdVideo: React.FC<AdVideoProps> = (p) => (
  <AbsoluteFill style={{background: C.bg, fontFamily: FONT, wordBreak: 'keep-all'}}>
    <Sequence durationInFrames={75}><Hook small={p.hookSmall} big={p.hookBig} /></Sequence>
    <Sequence from={75} durationInFrames={90}><Scene lines={p.scene} /></Sequence>
    <Sequence from={165} durationInFrames={105}><Product photo={p.photo} line={p.productLine} tips={p.tips} /></Sequence>
    <Sequence from={270} durationInFrames={60}><End text={p.end} account={p.account} /></Sequence>
    <AdBadge />
  </AbsoluteFill>
);
