import { type Accessor, type JSX, Text, View, windowSize } from "nsh";

import type { Project } from "@shared/api/projects-types";
import { Icon } from "../ui/icon";
import { Menu } from "../ui/menu";
import { MenuItem } from "../ui/menu-item";
import { projectConnectionLabel, projectLabel } from "./landing-project-labels";

export function LandingProjectMenu(props: {
	open: Accessor<boolean>;
	onOpenChange: (open: boolean) => void;
	projects: Accessor<Project[]>;
	project: Accessor<Project | null>;
	onSelect: (projectId: string) => void;
	trigger: JSX.Element;
}) {
	return (
		<Menu
			align="center"
			open={props.open()}
			onOpenChange={(event) => props.onOpenChange(event.open)}
			// React's `min-w-48 max-w-[calc(100vw-2rem)]`.
			popupStyle={{ minWidth: 192, maxWidth: windowSize().width - 32 }}
			trigger={props.trigger}
		>
			<View class="gap-1">
				{props.projects().map((candidate) => (
					<MenuItem
						testID={`landing-project:${candidate.id}`}
						indicatorClass="hidden"
						icon={<Icon name="Folder" size={14} />}
						class={
							props.project()?.id === candidate.id ? "bg-hover" : undefined
						}
						onSelect={() => props.onSelect(candidate.id)}
					>
						<Text
							class={`min-w-0 flex-1 truncate font-sans font-medium ${
								props.project()?.id === candidate.id
									? "text-hover-foreground"
									: ""
							}`}
						>
							{projectLabel(candidate)}
						</Text>
						<Text class="min-w-0 max-w-[50%] shrink truncate font-sans text-xs text-muted-foreground">
							{projectConnectionLabel(candidate)}
						</Text>
					</MenuItem>
				))}
			</View>
		</Menu>
	);
}
