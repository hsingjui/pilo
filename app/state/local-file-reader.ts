/** Reads a local file by URI; provided by the host shell where available. */
export interface LocalFileReader {
	readLocalFile?(uri: string): Promise<Uint8Array<ArrayBuffer>>;
}
