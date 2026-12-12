/** 与消息列表跟底阈值对齐，避免出现“既不自动跟底又不出现回到底部按钮”的死区。 */
export const CHAT_FOLLOW_BOTTOM_THRESHOLD_PX = 24;

/** 顶部渐隐遮罩从透明过渡到完全显示所需的滚动距离（pt/px）。 */
export const CHAT_TOP_FADE_DISTANCE_PX = 16;

const SCROLL_TO_LATEST_HIDE_THRESHOLD_PX = 12;

export function getChatTopFadeOpacity(scrollTop: number): number {
	if (!Number.isFinite(scrollTop) || scrollTop <= 0) return 0;
	if (scrollTop >= CHAT_TOP_FADE_DISTANCE_PX) return 1;
	return scrollTop / CHAT_TOP_FADE_DISTANCE_PX;
}

/** A scroll view's metrics, named as a DOM element's. */
export type ChatScrollElementLike = {
	clientHeight: number;
	scrollHeight: number;
	scrollTop: number;
};

export function getChatScrollMaxOffset(
	scrollElement: ChatScrollElementLike,
): number {
	return Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight);
}

export function shouldShowChatScrollToLatest(
	scrollElement: ChatScrollElementLike,
	currentlyVisible: boolean,
): boolean {
	const maxScrollOffset = getChatScrollMaxOffset(scrollElement);
	if (maxScrollOffset <= 0) return false;

	const distanceFromBottom = Math.max(
		0,
		maxScrollOffset - scrollElement.scrollTop,
	);

	return (
		distanceFromBottom >=
		(currentlyVisible
			? SCROLL_TO_LATEST_HIDE_THRESHOLD_PX
			: CHAT_FOLLOW_BOTTOM_THRESHOLD_PX)
	);
}
