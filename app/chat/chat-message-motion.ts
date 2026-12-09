import {
	cleanup,
	createMotion,
	effect,
	reduceMotion,
	untracked,
	type MotionSpec,
	type ViewStyle,
} from "nsh";

import type {
	ChatMessageEntrance,
	ChatMessageEntranceKind,
} from "@shared/chat/chat-message-entrance";
import { MOTION } from "../ui/motion";

export type ConsumeChatMessageEntrance = (
	index: number,
	kind: ChatMessageEntranceKind,
) => ChatMessageEntrance | null;

function entranceMotionFor(entrance: ChatMessageEntrance): {
	initial: { opacity: number; translateY: number; scale?: number };
	spec: MotionSpec;
} {
	if (entrance.kind === "user") {
		return {
			initial: { opacity: 0, translateY: 12, scale: 0.96 },
			spec: {
				keyframes: {
					opacity: [0, 1],
					translateY: [12, 0],
					scale: [0.96, 1],
				},
				duration: MOTION.duration.messageIn,
				easing: MOTION.easing.springOutTuple,
			},
		};
	}
	return {
		initial: { opacity: 0, translateY: 6 },
		spec: {
			keyframes: {
				opacity: [0, 1],
				translateY: [6, 0],
			},
			duration: MOTION.duration.calm,
			delay: entrance.staggered ? MOTION.duration.messageStagger : 0,
			easing: MOTION.easing.springOutTuple,
		},
	};
}

/**
 * Plays a one-shot entrance motion when a newly submitted/appended chat row
 * appears, while keeping recycled list cells cleanly at rest when scrolling.
 */
export function useChatMessageEntrance(options: {
	index?: () => number;
	kind: ChatMessageEntranceKind;
	consume?: ConsumeChatMessageEntrance;
}): ViewStyle | undefined {
	const { index, kind, consume } = options;
	if (!index || !consume) return undefined;

	const initialIndex = untracked(index);
	const initialEntrance = consume(initialIndex, kind);
	const initialConfig =
		initialEntrance && !reduceMotion()
			? entranceMotionFor(initialEntrance)
			: null;

	const motion = createMotion(
		initialConfig
			? {
					initial: initialConfig.initial,
					enter: initialConfig.spec,
				}
			: undefined,
	);

	let lastIndex = initialIndex;
	effect(() => {
		const nextIndex = index();
		if (nextIndex === lastIndex) return;
		lastIndex = nextIndex;
		// Always reset first so recycled cells never carry an in-flight transform.
		motion.reset();
		const nextEntrance = consume(nextIndex, kind);
		if (!nextEntrance || reduceMotion()) return;
		const nextConfig = entranceMotionFor(nextEntrance);
		// Seed starting channels explicitly so staggered delays never flash full opacity.
		motion.opacity.set(nextConfig.initial.opacity);
		motion.translateY.set(nextConfig.initial.translateY);
		if (nextConfig.initial.scale !== undefined) {
			motion.scale.set(nextConfig.initial.scale);
		}
		void motion.play(nextConfig.spec);
	});

	cleanup(() => motion.stop());
	return motion.style;
}
