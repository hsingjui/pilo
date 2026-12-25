const SCROLL_DIRECTION_EPSILON_PX = 0.5;

export interface ChatDisclosureFollowScrollInput {
	offsetY: number;
	maxOffset: number;
	isAtEnd: boolean;
}

export interface ChatDisclosureFollowScrollResult {
	followPaused: boolean;
	cancelPendingResume: boolean;
	scrolledUp: boolean;
}

export interface ChatDisclosureCollapseResult {
	followPaused: boolean;
	shouldCatchUpToEnd: boolean;
}

export interface ChatDisclosureFollowState {
	isPaused(): boolean;
	onExpand(wasFollowing: boolean, isAtEnd: boolean, key?: string): void;
	onCollapse(
		key?: string,
		isStillOpen?: (key: string) => boolean,
	): ChatDisclosureCollapseResult;
	onScroll(
		input: ChatDisclosureFollowScrollInput,
	): ChatDisclosureFollowScrollResult;
	onJumpToLatest(): void;
	onJumpAway(): void;
}

/**
 * Tracks temporary bottom-follow suspension caused by manually opening
 * disclosures in the native message list so collapsing them resumes
 * following (and catches up if streaming output grew meanwhile).
 */
export function createChatDisclosureFollow(): ChatDisclosureFollowState {
	let followPaused = false;
	let wasFollowingBeforeDisclosure = false;
	let pausedNearBottom = false;
	let pausedAtMaxOffset: number | null = null;
	let minOffsetYSincePause: number | null = null;
	let maxOffsetYForUpCheck: number | null = null;
	let lastOffsetY: number | null = null;
	let lastMaxOffset: number | null = null;
	const openKeys = new Set<string>();
	let unnamedOpenCount = 0;

	const resetPauseTracking = () => {
		followPaused = false;
		wasFollowingBeforeDisclosure = false;
		pausedNearBottom = false;
		pausedAtMaxOffset = null;
		minOffsetYSincePause = null;
		openKeys.clear();
		unnamedOpenCount = 0;
	};

	return {
		isPaused() {
			return followPaused;
		},

		onExpand(wasFollowing, isAtEnd, key) {
			if (wasFollowing) {
				wasFollowingBeforeDisclosure = true;
				pausedNearBottom = isAtEnd;
				pausedAtMaxOffset = lastMaxOffset;
			}
			followPaused = true;
			minOffsetYSincePause = lastOffsetY;
			maxOffsetYForUpCheck = lastOffsetY;
			if (key !== undefined) {
				openKeys.add(key);
			} else {
				unnamedOpenCount += 1;
			}
		},

		onCollapse(key, isStillOpen) {
			if (key !== undefined) {
				openKeys.delete(key);
			} else {
				unnamedOpenCount = Math.max(0, unnamedOpenCount - 1);
			}
			if (isStillOpen) {
				for (const tracked of openKeys) {
					if (!isStillOpen(tracked)) openKeys.delete(tracked);
				}
			}
			if (openKeys.size > 0 || unnamedOpenCount > 0) {
				return { followPaused, shouldCatchUpToEnd: false };
			}
			const shouldCatchUpToEnd = wasFollowingBeforeDisclosure;
			followPaused = false;
			wasFollowingBeforeDisclosure = false;
			pausedNearBottom = false;
			pausedAtMaxOffset = null;
			minOffsetYSincePause = null;
			if (shouldCatchUpToEnd) {
				maxOffsetYForUpCheck = null;
			}
			return { followPaused: false, shouldCatchUpToEnd };
		},

		onScroll({ offsetY, maxOffset, isAtEnd }) {
			const prevMaxOffset = lastMaxOffset;
			const clampedByShrink =
				isAtEnd &&
				prevMaxOffset !== null &&
				maxOffset < prevMaxOffset - SCROLL_DIRECTION_EPSILON_PX;
			const scrolledUp =
				!clampedByShrink &&
				maxOffsetYForUpCheck !== null &&
				offsetY < maxOffsetYForUpCheck - SCROLL_DIRECTION_EPSILON_PX;
			if (
				maxOffsetYForUpCheck === null ||
				offsetY > maxOffsetYForUpCheck ||
				scrolledUp ||
				clampedByShrink
			) {
				maxOffsetYForUpCheck = offsetY;
			}
			if (
				followPaused &&
				(minOffsetYSincePause === null || offsetY < minOffsetYSincePause)
			) {
				minOffsetYSincePause = offsetY;
			}
			lastOffsetY = offsetY;
			lastMaxOffset = maxOffset;

			if (!isAtEnd) {
				pausedNearBottom = false;
				if (scrolledUp) {
					wasFollowingBeforeDisclosure = false;
					return { followPaused, cancelPendingResume: true, scrolledUp };
				}
				return { followPaused, cancelPendingResume: false, scrolledUp };
			}

			if (followPaused) {
				if (pausedNearBottom && pausedAtMaxOffset === null) {
					pausedAtMaxOffset = offsetY;
				}
				const movedDownSincePause =
					minOffsetYSincePause !== null &&
					offsetY > minOffsetYSincePause + SCROLL_DIRECTION_EPSILON_PX;
				const reachedNewBottom =
					movedDownSincePause &&
					(!pausedNearBottom ||
						(pausedAtMaxOffset !== null &&
							offsetY > pausedAtMaxOffset + SCROLL_DIRECTION_EPSILON_PX));
				if (reachedNewBottom) {
					resetPauseTracking();
				}
			}
			return { followPaused, cancelPendingResume: false, scrolledUp };
		},

		onJumpToLatest() {
			resetPauseTracking();
			maxOffsetYForUpCheck = null;
		},

		onJumpAway() {
			wasFollowingBeforeDisclosure = false;
			pausedNearBottom = false;
			pausedAtMaxOffset = null;
		},
	};
}
