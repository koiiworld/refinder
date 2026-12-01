import React from 'react';
import {AbsoluteFill} from 'remotion';
import {C, FONT} from '../theme';

// 인스타 정보형 카드뉴스 (정지 이미지 1080x1350). posts/info-*.json → render-info.mjs
export type InfoSlide =
  | {kind: 'cover'; kicker?: string; lines: string[]; highlight?: string; sub?: string; ad?: boolean}
  | {kind: 'list'; label?: string; title: string; items: {head: string; body?: string}[]; note?: string}
  | {kind: 'end'; title: string; lines: string[]; cta?: string};

export type InfoCardProps = {account: string; slide: InfoSlide; page: number; total: number};

const Footer: React.FC<{account: string; page: number; total: number}> = ({account, page, total}) => (
  <div style={{position: 'absolute', left: 88, right: 88, bottom: 70, display: 'flex', justifyContent: 'space-between', fontSize: 30, fontWeight: 700, color: C.muted}}>
    <span>@{account}</span>
    <span>{page} / {total}</span>
  </div>
);

const Cover: React.FC<Extract<InfoSlide, {kind: 'cover'}>> = ({kicker, lines, highlight, sub, ad}) => (
  <div style={{position: 'absolute', left: 88, right: 88, top: 140, bottom: 150, display: 'flex', flexDirection: 'column', justifyContent: 'center'}}>
    {ad && <div style={{display: 'inline-block', fontSize: 30, fontWeight: 800, color: C.muted, border: `3px solid ${C.line}`, borderRadius: 12, padding: '6px 16px', marginBottom: 36}}>광고</div>}
    {kicker && <div style={{fontSize: 40, fontWeight: 800, color: C.accent, marginBottom: 44}}>{kicker}</div>}
    {lines.map((l, i) => (
      <div key={i} style={{fontSize: 110, fontWeight: 900, lineHeight: 1.2, letterSpacing: -3, color: C.ink}}>{l}</div>
    ))}
    {highlight && (
      <div style={{display: 'inline-block', marginTop: 30, fontSize: 110, alignSelf: 'flex-start', fontWeight: 900, lineHeight: 1.2, letterSpacing: -3, color: C.ink, background: `linear-gradient(transparent 58%, ${C.accentSoft} 58%)`}}>{highlight}</div>
    )}
    {sub && <div style={{marginTop: 70, fontSize: 48, fontWeight: 600, color: C.muted, lineHeight: 1.5}}>{sub}</div>}
  </div>
);

const List: React.FC<Extract<InfoSlide, {kind: 'list'}>> = ({label, title, items, note}) => (
  <div style={{position: 'absolute', left: 88, right: 88, top: 140, bottom: 150, display: 'flex', flexDirection: 'column', justifyContent: 'center'}}>
    {label && <div style={{fontSize: 42, fontWeight: 800, color: C.accent, marginBottom: 28}}>{label}</div>}
    <div style={{fontSize: 80, fontWeight: 900, lineHeight: 1.25, letterSpacing: -2, color: C.ink, marginBottom: 70}}>{title}</div>
    {items.map((it, i) => (
      <div key={i} style={{display: 'flex', gap: 30, alignItems: 'flex-start', background: C.card, borderRadius: 28, padding: '44px 44px', marginBottom: 30, border: `2px solid ${C.line}`}}>
        <div style={{flex: '0 0 72px', height: 72, borderRadius: 36, background: C.accent, color: '#fff', fontSize: 36, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center'}}>{i + 1}</div>
        <div>
          <div style={{fontSize: 54, fontWeight: 800, color: C.ink, lineHeight: 1.3, letterSpacing: -1}}>{it.head}</div>
          {it.body && <div style={{fontSize: 40, fontWeight: 500, color: C.muted, lineHeight: 1.45, marginTop: 12}}>{it.body}</div>}
        </div>
      </div>
    ))}
    {note && <div style={{marginTop: 24, fontSize: 36, fontWeight: 700, color: C.ink}}>{note}</div>}
  </div>
);

const End: React.FC<Extract<InfoSlide, {kind: 'end'}>> = ({title, lines, cta}) => (
  <div style={{position: 'absolute', left: 88, right: 88, top: 140, bottom: 150, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start'}}>
    <div style={{fontSize: 96, fontWeight: 900, lineHeight: 1.25, letterSpacing: -3, color: C.ink, marginBottom: 70, whiteSpace: 'pre-line'}}>{title}</div>
    {lines.map((l, i) => (
      <div key={i} style={{fontSize: 50, fontWeight: 600, color: C.ink, lineHeight: 1.6}}>{l}</div>
    ))}
    {cta && <div style={{marginTop: 90, display: 'inline-block', background: C.ink, color: C.bg, fontSize: 40, fontWeight: 800, borderRadius: 999, padding: '24px 44px'}}>{cta}</div>}
  </div>
);

export const InfoCard: React.FC<InfoCardProps> = ({account, slide, page, total}) => (
  <AbsoluteFill style={{background: C.bg, fontFamily: FONT, wordBreak: 'keep-all'}}>
    <div style={{position: 'absolute', left: 88, top: 80, width: 70, height: 10, background: C.accent, borderRadius: 5}} />
    {slide.kind === 'cover' && <Cover {...slide} />}
    {slide.kind === 'list' && <List {...slide} />}
    {slide.kind === 'end' && <End {...slide} />}
    <Footer account={account} page={page} total={total} />
  </AbsoluteFill>
);
