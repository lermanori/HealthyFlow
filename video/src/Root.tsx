import React from 'react';
import {Composition, Still} from 'remotion';
import {HealthyFlowHonestClock, HONEST_DURATION} from './honest';
import {HealthyFlowRollover, ROLLOVER_DURATION} from './rollover';
import {HealthyFlowSocial, SOCIAL_DURATION} from './social';
import {ads, SpeakAd, SpeakStill, SPEAK_DURATION} from './speak';
import {FPS} from './timing';

const vertical = {fps: FPS, width: 1080, height: 1920} as const;

export const RemotionRoot: React.FC = () => (
	<>
		<Composition id="HealthyFlowSocial" component={HealthyFlowSocial} durationInFrames={SOCIAL_DURATION} {...vertical} />
		<Composition id="HealthyFlowHonestClock" component={HealthyFlowHonestClock} durationInFrames={HONEST_DURATION} {...vertical} />
		<Composition id="HealthyFlowRollover" component={HealthyFlowRollover} durationInFrames={ROLLOVER_DURATION} {...vertical} />
		{ads.map((ad) => (
			<React.Fragment key={ad.id}>
				<Composition id={`Speak-${ad.id}`} component={SpeakAd} defaultProps={{ad}} durationInFrames={SPEAK_DURATION} {...vertical} />
				<Still id={`SpeakStill-${ad.id}`} component={SpeakStill} defaultProps={{ad}} width={1080} height={1350} />
			</React.Fragment>
		))}
	</>
);
