import { matchesMarker, PILO_MARKERS } from "@shared/pilo-markers";

/** Session ID prefix, command and confirm titles for the model catalog probe. */
export const PI_MODEL_PROBE_SESSION_PREFIX = "model-probe:";
export const PI_MODEL_CATALOG_COMMAND = "/pilo_model_catalog";
export const PI_MODEL_CATALOG_TITLE = PILO_MARKERS.MODEL_CATALOG;
export const PI_MODEL_CATALOG_ERROR_TITLE = PILO_MARKERS.MODEL_CATALOG_ERROR;

export function isPiModelCatalogTitle(
	title: string | null | undefined,
): boolean {
	return matchesMarker(title, PILO_MARKERS.MODEL_CATALOG);
}

export function isPiModelCatalogErrorTitle(
	title: string | null | undefined,
): boolean {
	return matchesMarker(title, PILO_MARKERS.MODEL_CATALOG_ERROR);
}
