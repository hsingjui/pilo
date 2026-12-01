import { type Accessor, computed, type JSX, Text, token, View } from "nsh";

import { userErrorMessage } from "@shared/app-error";
import { AppToaster, showToast } from "../shell/app-toasts";
import { t } from "../shell/i18n";
import { SidebarAction, SidebarSectionHeader } from "../shell/sidebar-parts";
import { Icon } from "../ui/icon";
import { Spinner } from "../ui/spinner";
import { textTooltip } from "../ui/tooltip";
import type { HostEntry, HostRegistry } from "./host-registry";

/** Keeps each visible Host in its own slot, independent of the shown workspace. */
export function HostList(props: {
	registry: HostRegistry;
	entries: Accessor<HostEntry[]>;
	sectionClass: string;
	renderProjects?: (
		host: Accessor<HostEntry>,
		fallback: Accessor<JSX.Element>,
	) => JSX.Element;
}) {
	const { registry } = props;
	const toasts = AppToaster();
	return (
		<Each of={props.entries()} key={(host: HostEntry) => host.hostId}>
			{(host) => {
				const { hostId } = host();
				const section = `env:host:${hostId}`;
				const name = () =>
					host().kind === "local" ? t("common.local") : host().name;
				const opening = () => registry.openingHostId() === hostId;
				const loadingProjects = computed(() => {
					const { kind, status, session } = host();
					return (
						props.renderProjects !== undefined &&
						kind === "remote" &&
						status === "connected" &&
						session?.store.state().status.type === "starting"
					);
				});
				const busy = () =>
					opening() || host().status === "connecting" || loadingProjects();
				const statusLabel = computed(() => {
					const { status, session } = host();
					if (opening() || loadingProjects())
						return t(
							status === "connected" ? "common.loading" : "hosts.connecting",
						);
					if (status !== "connected") return t(`hosts.${status}`);
					return session?.store.state().status.type === "failed"
						? t("common.loadFailed")
						: null;
				});
				const active = () => registry.activeHostId() === hostId;
				const openLabel = () => `${t("common.open")} · ${name()}`;
				const reconnect = () => {
					void registry.connect(hostId).catch((error: unknown) => {
						showToast(toasts, {
							variant: "error",
							title: t("connection.connectionFailed", { name: name() }),
							description: userErrorMessage(error),
						});
					});
				};
				const fallback = () => (
					<View testID={section} class={props.sectionClass}>
						<SidebarSectionHeader
							testID={`${section}:toggle`}
							icon="Monitor"
							title={name}
							label={() =>
								[
									props.renderProjects || busy() ? name() : openLabel(),
									statusLabel(),
								]
									.filter(Boolean)
									.join(" · ")
							}
							collapsed={() => true}
							disabled={!!props.renderProjects || busy()}
							onPress={() => {
								if (!props.renderProjects) registry.activate(hostId);
							}}
						>
							{() =>
								statusLabel() ? (
									<View class="shrink-0 flex-row items-center gap-1">
										{() =>
											busy() ? (
												<Spinner size={12} color={token("muted-foreground")} />
											) : null
										}
										<Text class="font-sans text-[11px] text-muted-foreground">
											{statusLabel}
										</Text>
									</View>
								) : null
							}
							{() =>
								props.renderProjects && host().status === "disconnected" ? (
									<SidebarAction
										testID={`${section}:reconnect`}
										label={`${t("hosts.connect")} · ${name()}`}
										tooltip={textTooltip(() => t("hosts.connect"))}
										disabled={busy()}
										onPress={reconnect}
									>
										<Icon name="RefreshCw" size={14} />
									</SidebarAction>
								) : null
							}
						</SidebarSectionHeader>
					</View>
				);
				return () =>
					props.renderProjects
						? props.renderProjects(host, fallback)
						: active()
							? null
							: fallback();
			}}
		</Each>
	);
}
