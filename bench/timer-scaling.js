(() => {
    "use strict";

    const sizes = [1000, 5000, 10000, 25000, 50000, 100000];

    const now = typeof performance !== "undefined" &&
        typeof performance.now === "function"
        ? () => performance.now()
        : () => Date.now();

    function runBatch(batchIndex) {
        if (batchIndex === sizes.length) {
            return;
        }

        const n = sizes[batchIndex];
        const handles = new Array(n);
        const expectedChecksum = n * (n - 1) / 2;

        let count = 0;
        let checksum = 0;
        let firstMismatch = -1;
        let unexpectedIndex;
        let closed = false;

        function onTimer(index) {
            if (closed) {
                throw new Error(
                    "timer-scaling late callback: n=" + n +
                    " index=" + index
                );
            }

            if (index !== count && firstMismatch === -1) {
                firstMismatch = count;
                unexpectedIndex = index;
            }

            checksum += index;
            ++count;
        }

        const start = now();

        for (let i = 0; i < n; ++i) {
            handles[i] = setTimeout(onTimer, 0, i);
        }

        setTimeout(() => {
            const ms = now() - start;
            closed = true;

            if (count !== n || firstMismatch !== -1 ||
                checksum !== expectedChecksum) {
                for (let i = 0; i < n; ++i) {
                    clearTimeout(handles[i]);
                }

                throw new Error(
                    "timer-scaling verification failed: n=" + n +
                    " count=" + count +
                    " firstMismatch=" + firstMismatch +
                    " actualIndex=" + unexpectedIndex +
                    " checksum=" + checksum +
                    " expectedChecksum=" + expectedChecksum
                );
            }

            handles.length = 0;

            console.log(JSON.stringify({ n, ms, checksum }));
            runBatch(batchIndex + 1);
        }, 0);
    }

    runBatch(0);
})();
