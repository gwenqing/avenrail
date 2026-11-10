/** Node timers overflow above 2^31-1 ms. An unbounded deadline needs no timer. */
export function armDeadline(deadline: number, expire: () => void): () => void {
    if (deadline === Infinity) return () => {};
    if (!Number.isFinite(deadline)) throw Error('Invalid deadline');
    let timer: NodeJS.Timeout;
    const schedule = () => {
        const remaining = deadline - Date.now();
        timer = setTimeout(() => {
            if (Date.now() >= deadline) expire();
            else schedule();
        }, Math.max(1, Math.min(remaining, 2_147_483_647)));
    };
    schedule();
    return () => clearTimeout(timer);
}
