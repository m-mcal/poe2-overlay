import type { HandleClientError } from '@sveltejs/kit/hooks';
import { plog } from '#lib/price/log.js';

/** Keep the real reason: the error page shows it and price-check.log records it. */
export const handleError: HandleClientError = ({ error }) => {
	const message = error instanceof Error ? error.message : String(error);
	plog(`UI error (${window.location.search || 'main'}): ${error instanceof Error ? (error.stack ?? message) : message}`);
	return { message };
};
