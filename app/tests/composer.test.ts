import { expect, open, test } from "nsh/test";

test("the composer types, submits a prompt and clears", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "do the thing");
	await app.submit("id:chat-composer-input");
	await app.waitFor("text:sent:prompt");
	expect(app.shows("id:composer-last-message >> text:do the thing")).toBe(true);
	expect(app.shows("id:chat-composer-input >> text:do the thing")).toBe(false);
});

test("editing in the middle of an unsent draft keeps the caret in place", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "hello world");
	for (let i = 0; i < 5; i++) await app.keyboard.press("arrowleft");
	await app.keyboard.press("x");
	await app.keyboard.press("y");
	expect(app.shows("id:chat-composer-input >> text:hello xyworld")).toBe(true);
});

test("switching chats isolates drafts per session and restores them when returning", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "session a draft");
	await app.press("id:fixture-switch-chat");
	await app.waitFor("id:chat-composer-input >> text:session a draft", {
		state: "gone",
	});
	await app.type("id:chat-composer-input", "session b draft");
	await app.press("id:fixture-switch-chat");
	await app.waitFor("id:chat-composer-input >> text:session a draft");
	await app.type("id:chat-composer-input", " discard this");
	await app.keyboard.press("mod+z");
	await app.waitFor("id:chat-composer-input >> text:discard this", {
		state: "gone",
	});
	expect(app.shows("id:chat-composer-input >> text:session a draft")).toBe(
		true,
	);
});

test("the send button prompts and an unfinished composition does not", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "hi");
	await app.compose("id:chat-composer-input", "nihao");
	await app.press("label:Send");
	expect(app.shows("text:sent:prompt")).toBe(false);
	await app.compose("id:chat-composer-input", "");
	await app.press("label:Send");
	await app.waitFor("text:sent:prompt");
});

test("a running chat stops and steers", async () => {
	const app = await open("./composer-running-fixture.tsx", {
		platform: "macos",
	});
	await app.press("label:Stop");
	await app.waitFor("text:sent:abort");
	await app.type("id:chat-composer-input", "adjust");
	await app.submit("id:chat-composer-input");
	await app.waitFor("text:sent:steer");
	expect(app.shows("id:composer-last-message >> text:adjust")).toBe(true);
});

test("desktop send mode menu stays open across live streaming updates and switches modes", async () => {
	const app = await open("./composer-running-fixture.tsx", {
		platform: "macos",
		clock: {},
	});
	await app.press("id:fixture-pulse-stream");
	await app.press("id:chat-composer-send-mode");
	await app.waitFor("id:chat-composer-send-mode:steer");
	await app.waitFor("id:chat-composer-send-mode:follow_up");
	await app.waitFor("id:chat-composer-send-mode:send_now");
	expect(app.shows("text:Stop and send now")).toBe(true);
	expect(app.shows("text:tick:0")).toBe(true);
	await app.wait(250);
	expect(app.shows("text:tick:3")).toBe(true);
	expect(app.shows("id:chat-composer-send-mode:steer")).toBe(true);
	await app.press("id:chat-composer-send-mode:follow_up");
	await app.waitFor("id:chat-composer-send-mode:follow_up", { state: "gone" });
	await app.type("id:chat-composer-input", "later");
	await app.submit("id:chat-composer-input");
	await app.waitFor("text:sent:follow_up");
});

test("@ starts on its file tab; Tab switches to sessions and renders inline + tray without raw path", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "@");
	await app.waitFor(
		"id:chat-composer-suggestion:0 >> text:chat-user-message-body.tsx",
	);
	// A bare `@` gives the keys to the tabs, with the Tab hint.
	expect(app.shows("text:Switch tabs")).toBe(true);
	await app.keyboard.press("tab");
	await app.waitFor("id:chat-composer-suggestion:0 >> text:Earlier chat");
	expect(app.shows("text:chat-user-message-body.tsx")).toBe(false);
	await app.keyboard.press("down");
	expect(app.shows("text:Switch tabs")).toBe(false);
	// Up from the first row goes back to the tabs.
	await app.keyboard.press("arrowup");
	expect(app.shows("text:Switch tabs")).toBe(true);
	await app.keyboard.press("down");
	await app.keyboard.press("enter");
	expect(app.shows("id:chat-composer-suggestions")).toBe(false);
	// 上方附件区和输入框都展示会话标题，不暴露原始路径文本。
	expect(
		app.shows("id:chat-composer-attachment:session >> text:Earlier chat"),
	).toBe(true);
	expect(
		app.shows("id:chat-composer-mention:session >> text:Earlier chat"),
	).toBe(true);
	expect(app.shows("text:@/sessions/earlier.jsonl")).toBe(false);
	// 提交时仍序列化为既有的纯文本协议。
	await app.submit("id:chat-composer-input");
	await app.waitFor("text:sent:prompt");
	expect(
		app.shows("id:composer-last-message >> text:@/sessions/earlier.jsonl"),
	).toBe(true);
});

test("the @ tabs and rows take the pointer, hover shows full path, and tray remove syncs editor", async () => {
	const app = await open("./composer-idle-fixture.tsx", {
		platform: "macos",
		width: 600,
		height: 500,
	});
	await app.type("id:chat-composer-input", "@");
	await app.waitFor(
		"id:chat-composer-suggestion:0 >> text:chat-user-message-body.tsx",
	);
	await app.press("id:chat-composer-mention-tab:session");
	await app.waitFor("id:chat-composer-suggestion:0 >> text:Earlier chat");
	await app.press("id:chat-composer-mention-tab:file");
	await app.waitFor(
		"id:chat-composer-suggestion:0 >> text:chat-user-message-body.tsx",
	);
	await app.press("id:chat-composer-suggestion:0");

	expect(
		app.shows(
			"id:chat-composer-attachment:file >> text:chat-user-message-body.tsx",
		),
	).toBe(true);
	expect(
		app.shows(
			"id:chat-composer-mention:file >> text:chat-user-message-body.tsx",
		),
	).toBe(true);
	expect(app.shows('text:@"src/chat-user-message-body.tsx"')).toBe(false);

	// 点击输入框内联节点保持可点击且不报错。
	await app.press("id:chat-composer-mention:file");
	// 悬停输入框内联节点展示完整路径。
	await app.hover("id:chat-composer-mention:file");
	await app.waitFor("text:src/chat-user-message-body.tsx");

	// 附件区保留文件名，输入框内显示短标签，悬停显示详情。
	await app.press("id:fixture-attach-image");
	await app.waitFor("id:chat-composer-image >> text:shot.png");
	expect(app.shows("id:chat-composer-mention:image >> text:image 1")).toBe(
		true,
	);
	await app.press("id:chat-composer-mention:image");
	await app.hover("id:chat-composer-mention:image");
	await app.waitFor("text:/shot\\.png · /");

	// 移除上方文件芯片同步从输入框移除内联节点，图片不受影响。
	await app.press("label:Remove chat-user-message-body.tsx");
	expect(app.shows("id:chat-composer-attachment:file")).toBe(false);
	expect(app.shows("id:chat-composer-mention:file")).toBe(false);
	expect(app.shows("id:chat-composer-image >> text:shot.png")).toBe(true);
	expect(app.shows("id:chat-composer-mention:image >> text:image 1")).toBe(
		true,
	);

	// 同项目切换会话按会话隔离图片；切回原会话仍保留，移除后不再恢复。
	await app.press("id:fixture-switch-chat");
	await app.waitFor("id:chat-composer-image", { state: "gone" });
	expect(app.shows("id:chat-composer-mention:image")).toBe(false);
	await app.press("id:fixture-switch-chat");
	await app.waitFor("id:chat-composer-image >> text:shot.png");
	expect(app.shows("id:chat-composer-mention:image >> text:image 1")).toBe(
		true,
	);
	await app.press("label:Remove shot.png");
	await app.waitFor("id:chat-composer-image", { state: "gone" });
	await app.waitFor("id:chat-composer-mention:image", { state: "gone" });
	await app.press("id:fixture-switch-chat");
	await app.press("id:fixture-switch-chat");
	expect(app.shows("id:chat-composer-image")).toBe(false);
	expect(app.shows("id:chat-composer-mention:image")).toBe(false);
});

test("attaching images consecutively separates them with spaces and shows them in the attachment tray", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.press("id:fixture-attach-image");
	await app.waitFor("id:chat-composer-image >> text:shot.png");
	await app.press("id:fixture-attach-second-image");
	await app.waitFor("id:chat-composer-image >> text:shot-2.png");
	expect(app.count("id:chat-composer-image")).toBe(2);
	expect(app.count("id:chat-composer-mention:image")).toBe(2);
	expect(app.shows("id:chat-composer-input >> text:\ufffc \ufffc ")).toBe(true);
	await app.press("label:Send");
	await app.waitFor("text:sent:prompt");
	expect(
		app.shows(
			"id:composer-last-message >> text:[Image 1: shot.png] [Image 2: shot-2.png]",
		),
	).toBe(true);
});

test("removing the first image renumbers the remaining inline image", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.press("id:fixture-attach-image");
	await app.waitFor("id:chat-composer-mention:image >> text:image 1");
	await app.press("id:fixture-attach-second-image");
	await app.waitFor("id:chat-composer-mention:image >> text:image 2");

	await app.press("label:Remove shot.png");
	await app.waitFor("id:chat-composer-mention:image >> text:image 2", {
		state: "gone",
	});
	await app.waitFor("id:chat-composer-mention:image >> text:image 1");
	expect(app.count("id:chat-composer-mention:image")).toBe(1);
	expect(app.shows("id:chat-composer-image >> text:shot-2.png")).toBe(true);
	await app.hover("id:chat-composer-mention:image");
	await app.waitFor("text:/shot-2\\.png · /");
});

test("an @ query without matches, or whose search fails, says so", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "@zzz");
	await app.waitFor("text:No File matches “zzz”");
	await app.clear("id:chat-composer-input");
	await app.type("id:chat-composer-input", "@fail");
	await app.waitFor("text:No File matches “fail”");
	expect(app.count("id:chat-composer-suggestion:0")).toBe(0);
});

test("/ shows built-in allowlisted commands and cached skill/prompt commands, filters and picks", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "/");
	await app.waitFor("id:chat-composer-suggestion:0 >> text:/new");
	expect(app.shows("text:/compact")).toBe(true);
	expect(app.shows("text:/skill:review")).toBe(true);
	expect(app.shows("text:/plan")).toBe(true);
	// Filter down to the skill command and pick it with Enter.
	await app.type("id:chat-composer-input", "review");
	await app.waitFor("id:chat-composer-suggestion:0 >> text:/skill:review");
	await app.keyboard.press("enter");
	expect(app.shows("id:chat-composer-input >> text:/skill:review ")).toBe(true);
	expect(app.shows("id:chat-composer-suggestions")).toBe(false);
});

test("/ unmatched query shows empty state and /new triggers a new chat", async () => {
	const app = await open("./composer-idle-fixture.tsx", { platform: "macos" });
	await app.type("id:chat-composer-input", "/zzz");
	await app.waitFor("text:No Pi command matches “zzz”");
	await app.clear("id:chat-composer-input");
	await app.type("id:chat-composer-input", "/new");
	await app.waitFor("id:chat-composer-suggestion:0 >> text:/new");
	await app.keyboard.press("enter");
	await app.submit("id:chat-composer-input");
	await app.waitFor("text:new-chat");
});

test("/ merges live extension commands on a running session and excludes /llama", async () => {
	const app = await open("./composer-running-fixture.tsx", {
		platform: "macos",
	});
	await app.type("id:chat-composer-input", "/");
	await app.waitFor("text:/deploy");
	expect(app.shows("text:/new")).toBe(true);
	expect(app.shows("text:/compact")).toBe(true);
	expect(app.shows("text:/skill:review")).toBe(true);
	expect(app.shows("text:/llama")).toBe(false);
});
