import { batch, mount, signal, Storage, Text, untracked, View } from "nsh";

import { replayConversationEvents } from "@shared/chat/conversation-replay";
import { AppToaster, AppToasts, AppToastStack } from "../ui/app-toasts";
import { initializeI18n } from "../state/i18n";
import { ChatMarkdown, type ChatMarkdownFileLink } from "../chat/chat-markdown";
import { ChatMessageList } from "../chat/chat-message-list";
import { ChatReadingFont, chatReadingFont } from "../chat/chat-reading-font";
import type { ChatTranscriptState } from "../state/chat-transcript-store";
import { context, turn } from "./chat-conversation-fixture";

/**
 * The message list over a reply of Markdown (`fixture.scenario` `reply`, or
 * `streaming` for a reply still coming), plus the `ChatMarkdown` the shell
 * wires up — its project, image reader and link handler — under texts that
 * show what presses reported: `file:` the project file link a press
 * resolved to, `image:` the path the reader was asked for or `failed` when
 * the read threw. `plain` keeps the message's default body.
 */
const doc = [
	"## Reply heading",
	"",
	"A paragraph with **bold words** and `inline code`.",
	"",
	"- one",
	"- two",
	"",
	"| name | value |",
	"| --- | --- |",
	"| a | 1 |",
	"",
	"> a quote",
	"",
	"```ts",
	"const answer: number = 42;",
	"```",
	"",
	"Above the image",
	"",
	"![shot](./shot.png)",
	"",
	"Below the image",
	"",
	"[the project file](./src/main.ts#L10) and [`src/coded.ts:14`](src/coded.ts)",
	"",
	"Inline code `src/other.ts:20-25` and `src/prose.ts`（第 7 行）and plain text app/plain.ts:3.",
	"",
	"Non-file `console.log` stays code.",
	"",
	"[the site](https://example.com/docs)",
	"",
].join("\n");

const png =
	"iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAATSURBVBhXY/iPA4S4uDgYGBgYAAAA//8DAI34Uw8AAAAASUVORK5CYII=";

function pngBytes(): Uint8Array {
	const binary = atob(png);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

async function run() {
	await initializeI18n();
	const scenario = (await Storage.getItem("fixture.scenario")) ?? "reply";
	if (scenario === "smooth") {
		const text = signal("Start.");
		const streaming = signal(true);
		const textKey = signal("turn-1");
		const flushKey = signal(0);
		const layoutCount = signal(0);
		const burst = `\n\n${"Smooth streaming delta segment. ".repeat(12)}\n\nSHARED_END\n\n`;
		const triggerBurst = () => text.set(`${text()}${burst}TAIL_END`);
		const triggerSettle = () => streaming.set(false);
		const triggerRecycle = () =>
			batch(() => {
				textKey.set("turn-2");
				// Reuse the visible prefix so only the key change forces a flush.
				text.set(`Start.${burst}RECYCLED_END`);
			});
		mount(() => (
			<View class="flex-1 items-start gap-2 p-2">
				<View class="flex-row gap-2">
					<View testID="burst" onPress={triggerBurst}>
						<Text>Burst</Text>
					</View>
					<View
						testID="burst-settle"
						onPress={() => {
							triggerBurst();
							void Promise.resolve().then(triggerSettle);
						}}
					>
						<Text>Settle</Text>
					</View>
					<View
						testID="burst-recycle"
						onPress={() => {
							triggerBurst();
							void Promise.resolve().then(triggerRecycle);
						}}
					>
						<Text>Recycle</Text>
					</View>
					<View
						testID="reveal"
						onPress={() =>
							batch(() => {
								text.set(`${text()}${burst}REVEALED_END`);
								flushKey.update((key) => key + 1);
							})
						}
					>
						<Text>Reveal</Text>
					</View>
					<Text testID="layout-count">{() => `layouts:${layoutCount()}`}</Text>
				</View>
				<View
					class="w-[420px]"
					onLayout={() => layoutCount.set(untracked(layoutCount) + 1)}
				>
					<ChatMarkdown
						text={text}
						textKey={textKey}
						streaming={streaming}
						flushKey={flushKey}
					/>
				</View>
			</View>
		));
		return;
	}
	if (scenario === "math") {
		const scale = signal<number | undefined>(undefined);
		mount(() => (
			<ChatReadingFont.Provider
				value={() => chatReadingFont({ mathFontScale: scale() })}
			>
				<View class="items-start">
					<View testID="inline-math">
						<ChatMarkdown text={() => "Inline $\\frac{a}{b}$ formula."} />
					</View>
					<View testID="display-math">
						<ChatMarkdown text={() => "$$\n\\frac{a}{b}\n$$"} />
					</View>
					<View testID="plain-markdown">
						<ChatMarkdown text={() => "Plain text stays the same."} />
					</View>
					<View testID="smaller-formulas" onPress={() => scale.set(100)}>
						<Text>Smaller formulas</Text>
					</View>
					<View testID="larger-formulas" onPress={() => scale.set(144)}>
						<Text>Larger formulas</Text>
					</View>
				</View>
			</ChatReadingFont.Provider>
		));
		return;
	}
	const events =
		scenario === "streaming"
			? turn(0, "Show me Markdown.", doc).slice(0, 3)
			: turn(0, "Show me Markdown.", doc);
	const state: ChatTranscriptState = {
		sessionKey: "chat-fixture",
		status: "ready",
		conversation: replayConversationEvents(events, context()),
		historyPrefix: [],
		source: "history",
	};
	const file = signal("file:none");
	const image = signal("image:none");
	const toasts = new AppToasts();
	mount(() => (
		<AppToaster.Provider value={toasts}>
			<View class="flex-1">
				<ChatMessageList
					transcript={() => state}
					messages={() => state.conversation?.messages ?? []}
					{...(scenario === "plain"
						? {}
						: {
								assistantBody: (message) => (
									<ChatMarkdown
										text={() => message().text}
										streaming={() => message().streaming === true}
										project={() => ({ id: "p1", path: "/work/demo" })}
										readProjectImage={async (_projectId, path) => {
											if (scenario === "readerror") {
												image.set("image:failed");
												throw new Error("no file");
											}
											image.set(`image:read ${path}`);
											return pngBytes();
										}}
										onFileLink={(link: ChatMarkdownFileLink) =>
											file.set(
												`file:${link.url}#${link.lineRange ? `${link.lineRange.start}-${link.lineRange.end}` : "none"}`,
											)
										}
									/>
								),
							})}
				/>
				<View class="flex-row gap-2 p-2">
					<Text testID="file" class="text-xs">
						{() => file()}
					</Text>
					<Text testID="image-state" class="text-xs">
						{() => image()}
					</Text>
				</View>
				<AppToastStack toasts={toasts} />
			</View>
		</AppToaster.Provider>
	));
}

await run();
