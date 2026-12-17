import {
	cleanup,
	computed,
	createMotion,
	effect,
	Image,
	linkedSignal,
	reduceMotion,
	signal,
	Text,
	token,
	untracked,
	View,
} from "nsh";
import { Button as BaseButton } from "nsh/base";

import type { ChatConversationImage } from "@shared/chat/conversation-types";
import { t } from "../state/i18n";
import { blurOnPointerPress, focusRingStyle } from "../ui/focus-ring-style";
import { Icon } from "../ui/icon";
import { MOTION, tactileTransition } from "../ui/motion";
import { Skeleton } from "../ui/skeleton";
import { Tooltip } from "../ui/tooltip";
import { ChatMediaActions } from "./chat-media-actions";
import { ChatMentionInline } from "./chat-mention-inline";
import type { ChatReadingFont } from "./chat-reading-font";

type ImageState =
	| { type: "loading" }
	| { type: "ready"; url: string }
	| { type: "error" };

/** The images a user message carries, as thumbnails that open the lightbox. */
export function ChatUserImages(props: {
	images: () => readonly ChatConversationImage[];
}) {
	return (
		<View class="max-w-full flex-row flex-wrap justify-end gap-1.5">
			<Each of={props.images()} key={(image) => image.id}>
				{(image) => <ChatUserImage image={image} />}
			</Each>
		</View>
	);
}

export function ChatUserImage(props: {
	image: () => ChatConversationImage;
	inline?: { index: number; name: string; font: ChatReadingFont };
}) {
	const media = ChatMediaActions();
	const attempt = signal(0);
	const read = media.readUserImage;
	const identity = computed(() => {
		const image = props.image();
		return `${image.source ?? "history"}\0${image.id}\0${image.mimeType}`;
	});
	const label = () =>
		props.inline?.name || props.image().name || t("chat.image");
	const state = linkedSignal<ImageState>(() => {
		identity();
		attempt();
		return read ? { type: "loading" } : { type: "error" };
	});
	effect(() => {
		if (!read) return;
		identity();
		attempt();
		const image = untracked(props.image);
		let live = true;
		read(image).then(
			(url) => live && state.set({ type: "ready", url }),
			() => live && state.set({ type: "error" }),
		);
		return () => {
			live = false;
		};
	});
	const press = () => {
		const current = state();
		if (current.type === "ready") {
			media.openImage?.({
				url: current.url,
				name: label(),
				size: props.image().size,
			});
		} else if (current.type === "error") {
			attempt.set(attempt() + 1);
		}
	};
	const inline = props.inline;
	if (inline) {
		return () => {
			const current = state();
			return (
				<ChatMentionInline
					testID="chat-user-mention:image"
					kind="image"
					path={props.image().id}
					label={t("chat.imageInlineLabel", { index: inline.index })}
					imageName={inline.name}
					imageUrl={current.type === "ready" ? current.url : undefined}
					fontSize={inline.font.fontSize}
					fontFamily={inline.font.fontFamily}
					accessibilityLabel={
						current.type === "error"
							? t("chat.loadImageFailedRetry")
							: t("chat.viewImage", { name: inline.name })
					}
					onPress={current.type === "loading" ? undefined : press}
				/>
			);
		};
	}
	const pointerBlur = blurOnPointerPress();
	return (
		<BaseButton
			testID="chat-user-image"
			ref={pointerBlur.ref}
			onMouseUp={pointerBlur.onMouseUp}
			class="size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-foreground/10 bg-muted/40 hover:border-foreground/25 active:scale-[0.97] focus-visible:outline-hidden"
			style={tactileTransition("border-color, scale")}
			focusVisibleStyle={focusRingStyle(token("ring"))}
			accessibilityLabel={
				state().type === "error"
					? t("chat.loadImageFailedRetry")
					: t("chat.viewImage", { name: label() })
			}
			tooltip={
				state().type === "error" ? (
					<Tooltip>
						<Text class="font-sans">
							{() => t("chat.loadImageFailedRetry")}
						</Text>
					</Tooltip>
				) : undefined
			}
			onPress={press}
		>
			{() => {
				const current = state();
				if (current.type === "ready") {
					const fade = createMotion({
						enter: reduceMotion()
							? undefined
							: {
									keyframes: { opacity: [0, 1] },
									duration: MOTION.duration.view,
									easing: MOTION.easing.standardTuple,
								},
					});
					cleanup(() => fade.stop());
					return (
						<View class="size-full" style={fade.style}>
							<Image
								src={current.url}
								accessibilityLabel={label()}
								class="size-full"
								style={{ objectFit: "cover" }}
								onError={() => state.set({ type: "error" })}
							/>
						</View>
					);
				}
				if (current.type === "error") {
					return (
						<Icon name="ImageOff" size={16} color={token("muted-foreground")} />
					);
				}
				return <Skeleton class="size-full rounded-none" />;
			}}
		</BaseButton>
	);
}
