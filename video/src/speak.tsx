import React from 'react';
import {AbsoluteFill, Easing, Img, interpolate, Sequence, staticFile, useCurrentFrame} from 'remotion';

// Sound-off ads for the Speak flow. review.png is the real app screen, copied from
// public/landing/speak; the listening screen is redrawn so the words can arrive one by one.
const C = {sage: '#A9C7B6', ink: '#14201A', night: '#16181C', paper: '#F2F3F5', bezel: '#0B0C0E'};
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
const WORDS =
	'Call Dana tomorrow at ten, send Tom the quote by Thursday, pay the venue on Friday, meet Lena Monday at three, and lunch with Max on the sixteenth at one.'.split(' ');

type Ad = {id: string; hook: string; turn: string};
export const ads: Ad[] = [
	{id: 'meeting', hook: 'You just left a meeting.', turn: 'And promised five things.'},
	{id: 'remember', hook: '“I’ll remember.”', turn: 'You won’t.'},
	{id: 'forms', hook: 'Stop filling in calendar forms.', turn: 'Just say it.'},
];

const HOOK = 75;
const LISTEN = 150;
const REVIEW = 90;
const OUTRO = 90;
export const SPEAK_DURATION = HOOK + LISTEN + REVIEW + OUTRO;

const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;
const ease = {...clamp, easing: Easing.out(Easing.cubic)};

const Big: React.FC<{size?: number; children: React.ReactNode}> = ({size = 132, children}) => (
	<div style={{fontSize: size, fontWeight: 700, letterSpacing: '-0.035em', lineHeight: 1.04, textWrap: 'balance'}}>{children}</div>
);

const Ground: React.FC<{children: React.ReactNode}> = ({children}) => (
	<AbsoluteFill style={{background: C.sage, color: C.ink, fontFamily: FONT}}>{children}</AbsoluteFill>
);

// `scale` maps the app's own 390pt width onto the canvas.
const Phone: React.FC<{top: number; scale: number; width: number; children: React.ReactNode}> = ({top, scale, width, children}) => (
	<div
		style={{
			position: 'absolute',
			top,
			left: (width - 414 * scale) / 2,
			width: 414,
			height: 908,
			transform: `scale(${scale})`,
			transformOrigin: '0 0',
			borderRadius: 62,
			border: `12px solid ${C.bezel}`,
			background: C.night,
			color: C.paper,
			overflow: 'hidden',
		}}
	>
		<div style={{position: 'absolute', top: 40, width: 390, height: 844}}>{children}</div>
	</div>
);

const Title: React.FC<{children: string}> = ({children}) => (
	<div style={{position: 'absolute', top: 190, width: '100%', textAlign: 'center'}}>
		<Big size={92}>{children}</Big>
	</div>
);

const PHONE = {top: 350, scale: 1.42, width: 1080};

const Hook: React.FC<{ad: Ad}> = ({ad}) => {
	const frame = useCurrentFrame();
	const second = interpolate(frame, [30, 40], [0, 1], ease);
	return (
		<Ground>
			<AbsoluteFill style={{justifyContent: 'center', padding: '0 90px 160px'}}>
				<Big>{ad.hook}</Big>
				<div style={{marginTop: 44, opacity: second, transform: `translateY(${(1 - second) * 40}px)`, color: '#fff'}}>
					<div style={{display: 'inline-block', background: C.ink, borderRadius: 36, padding: '30px 40px'}}>
						<Big size={76}>{ad.turn}</Big>
					</div>
				</div>
			</AbsoluteFill>
		</Ground>
	);
};

const Listening: React.FC = () => {
	const frame = useCurrentFrame();
	const shown = Math.floor(interpolate(frame, [12, 126], [0, WORDS.length], clamp));
	const pulse = (Math.sin(frame / 5) + 1) / 2;
	const enter = interpolate(frame, [0, 14], [1, 0], ease);
	return (
		<Ground>
			<Title>Say it once.</Title>
			<div style={{position: 'absolute', inset: 0, transform: `translateY(${enter * 1600}px)`}}>
				<Phone {...PHONE}>
					<div style={{padding: '0 20px'}}>
						<div style={{paddingTop: 18, fontSize: 16, fontWeight: 600}}>HealthyFlow</div>
						<div style={{marginTop: 26, fontSize: 32, fontWeight: 600, letterSpacing: '-0.02em'}}>I’m listening.</div>
						<div style={{marginTop: 14, fontSize: 25, lineHeight: 1.4}}>{WORDS.slice(0, shown).join(' ')}</div>
					</div>
					<div
						style={{
							position: 'absolute',
							left: 147,
							top: 724,
							width: 96,
							height: 96,
							borderRadius: '50%',
							background: C.sage,
							boxShadow: `0 0 0 ${8 + pulse * 14}px rgba(169,199,182,.22)`,
							display: 'grid',
							placeItems: 'center',
						}}
					>
						<div style={{width: 24, height: 24, border: `3px solid ${C.ink}`, borderRadius: 4}} />
					</div>
				</Phone>
			</div>
		</Ground>
	);
};

const Review: React.FC = () => {
	const frame = useCurrentFrame();
	const tap = interpolate(frame, [52, 62], [0, 1], ease);
	const press = interpolate(frame, [60, 66, 76], [0, 1, 0], clamp);
	return (
		<Ground>
			<Title>Check the list.</Title>
			<Phone {...PHONE}>
				<Img src={staticFile('review.png')} style={{width: 390, height: 844}} />
				<div style={{position: 'absolute', left: 20, top: 716, width: 350, height: 56, borderRadius: 12, background: C.ink, opacity: press * 0.22}} />
				<div
					style={{
						position: 'absolute',
						left: 250,
						top: 722 + (1 - tap) * 100,
						width: 56,
						height: 56,
						borderRadius: '50%',
						background: 'rgba(255,255,255,.75)',
						border: `2px solid rgba(20,32,26,.35)`,
						opacity: tap,
						transform: `scale(${1 - press * 0.2})`,
					}}
				/>
			</Phone>
		</Ground>
	);
};

const Outro: React.FC = () => {
	const frame = useCurrentFrame();
	const cta = interpolate(frame, [14, 26], [0, 1], ease);
	return (
		<Ground>
			<AbsoluteFill style={{justifyContent: 'center', padding: '0 90px 200px'}}>
				<Big>Say it. It’s in your calendar.</Big>
				<div style={{marginTop: 70, opacity: cta}}>
					<div style={{display: 'inline-block', background: C.ink, color: '#fff', borderRadius: 36, padding: '34px 54px', fontSize: 54, fontWeight: 600}}>Get early access</div>
					<div style={{marginTop: 40, fontSize: 46}}>
						<b style={{fontWeight: 650}}>healthyflow.app</b>
						<br />
						Coming to iPhone
					</div>
				</div>
			</AbsoluteFill>
		</Ground>
	);
};

export const SpeakAd: React.FC<{ad: Ad}> = ({ad}) => (
	<AbsoluteFill style={{background: C.sage}}>
		<Sequence durationInFrames={HOOK}>
			<Hook ad={ad} />
		</Sequence>
		<Sequence from={HOOK} durationInFrames={LISTEN}>
			<Listening />
		</Sequence>
		<Sequence from={HOOK + LISTEN} durationInFrames={REVIEW}>
			<Review />
		</Sequence>
		<Sequence from={HOOK + LISTEN + REVIEW} durationInFrames={OUTRO}>
			<Outro />
		</Sequence>
	</AbsoluteFill>
);

// Feed image: 1080x1350.
export const SpeakStill: React.FC<{ad: Ad}> = ({ad}) => (
	<Ground>
		<div style={{position: 'absolute', top: 80, left: 80, right: 80}}>
			<Big size={92}>{ad.hook}</Big>
			<div style={{marginTop: 22, fontSize: 38, fontWeight: 500}}>
				{ad.turn} {ad.id === 'forms' ? 'It’s in your calendar.' : 'Say it. It’s in your calendar.'}
			</div>
		</div>
		<Phone top={460} scale={1.5} width={1080}>
			<Img src={staticFile('review.png')} style={{width: 390, height: 844}} />
		</Phone>
	</Ground>
);
