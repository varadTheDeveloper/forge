(async function () {
    "use strict";

    const node24 = typeof process !== "undefined" && process.versions?.node?.startsWith("24.");
    const accessError = node24 ? "InvalidAccessException" : "InvalidAccessError";

    const subtle = globalThis.crypto.subtle;
    let checks = 0;
    let failures = 0;

    function fail(label, detail) {
        ++failures;
        console.log("WRAP-MODES FAIL " + label + ": " + detail);
    }

    function check(condition, label) {
        ++checks;
        if (!condition) {
            fail(label, "assertion failed");
        }
    }

    function equalBytes(actual, expected) {
        const a = new Uint8Array(actual);
        const b = new Uint8Array(expected);
        if (a.length !== b.length) {
            return false;
        }
        for (let i = 0; i < a.length; ++i) {
            if (a[i] !== b[i]) {
                return false;
            }
        }
        return true;
    }

    function equalUsages(actual, expected) {
        return actual.length === expected.length &&
            expected.every(function (usage) {
                return actual.includes(usage);
            });
    }

    async function rejects(operation, expectedName, label) {
        ++checks;
        try {
            await operation();
            fail(label, "expected " + expectedName + ", operation succeeded");
        } catch (error) {
            if (!error || error.name !== expectedName) {
                fail(label, "expected " + expectedName + ", got " + String(error));
            }
        }
    }

    async function run(label, operation) {
        try {
            await operation();
        } catch (error) {
            ++checks;
            fail(label, String(error));
        }
    }

    function bytes(length, seed) {
        const result = new Uint8Array(length);
        for (let i = 0; i < length; ++i) {
            result[i] = (seed + i * 37) & 255;
        }
        return result;
    }

    const modes = ["AES-CBC", "AES-CTR", "AES-GCM"];
    const formats = ["raw", "jwk"];
    const targets = [
        {
            name: "HMAC",
            algorithm: { name: "HMAC", hash: "SHA-256" },
            material: bytes(32, 17),
            usages: ["sign", "verify"],
            restrictedUsages: ["verify"],
            invalidUsage: "encrypt",
            jwkAlg: "HS256"
        },
        {
            name: "AES-GCM",
            algorithm: { name: "AES-GCM" },
            material: bytes(16, 91),
            usages: ["encrypt", "decrypt"],
            restrictedUsages: ["decrypt"],
            invalidUsage: "sign",
            jwkAlg: "A128GCM"
        }
    ];

    let sequence = 0;

    function wrapAlgorithm(mode) {
        const nonce = ++sequence;
        const value = bytes(16, 53);
        const view = new DataView(value.buffer);
        view.setUint32(0, nonce, false);

        if (mode === "AES-CBC") {
            return { name: mode, iv: value };
        }
        if (mode === "AES-CTR") {
            return { name: mode, counter: value, length: 64 };
        }
        return {
            name: mode,
            iv: value.slice(0, 12),
            additionalData: bytes(13, 117),
            tagLength: 128
        };
    }

    function checkKey(key, target, extractable, usages, label) {
        check(key.type === "secret", label + " type");
        check(key.algorithm.name === target.name, label + " algorithm");
        check(key.algorithm.length === target.material.byteLength * 8,
            label + " bit length");
        check(key.extractable === extractable, label + " extractable");
        check(equalUsages(key.usages, usages), label + " usages");

        if (target.name === "HMAC") {
            check(key.algorithm.hash.name === "SHA-256", label + " hash");
        }
    }

    async function checkFunctional(original, restored, target, label) {
        const message = bytes(43, 201);

        if (target.name === "HMAC") {
            const signature = await subtle.sign("HMAC", original, message);
            check(await subtle.verify("HMAC", restored, signature, message),
                label + " verifies original signature");

            const changed = message.slice();
            changed[0] ^= 1;
            check(!(await subtle.verify("HMAC", restored, signature, changed)),
                label + " rejects changed message");
        } else {
            const algorithm = wrapAlgorithm("AES-GCM");
            const ciphertext = await subtle.encrypt(algorithm, original, message);
            const plaintext = await subtle.decrypt(algorithm, restored, ciphertext);
            check(equalBytes(plaintext, message), label + " decrypts original ciphertext");
        }
    }

    async function testRoundTrip(mode, format, wrappingKey, target, original) {
        const label = mode + " " + format + " " + target.name;
        const algorithm = wrapAlgorithm(mode);
        const wrapped = await subtle.wrapKey(format, original, wrappingKey, algorithm);

        check(wrapped instanceof ArrayBuffer, label + " wrapped ArrayBuffer");
        check(wrapped.byteLength > 0, label + " wrapped nonempty");

        if (mode === "AES-CBC") {
            check(wrapped.byteLength % 16 === 0, label + " CBC block alignment");
        }

        if (format === "raw") {
            const size = target.material.byteLength;
            const expectedSize = mode === "AES-CBC"
                ? (Math.floor(size / 16) + 1) * 16
                : mode === "AES-GCM" ? size + 16 : size;
            check(wrapped.byteLength === expectedSize, label + " wrapped length");
        }

        const restored = await subtle.unwrapKey(
            format, wrapped, wrappingKey, algorithm,
            target.algorithm, true, target.usages
        );

        checkKey(restored, target, true, target.usages, label);

        const raw = await subtle.exportKey("raw", restored);
        check(equalBytes(raw, target.material), label + " raw material");

        const jwk = await subtle.exportKey("jwk", restored);
        const originalJwk = await subtle.exportKey("jwk", original);
        check(jwk.kty === "oct", label + " JWK kty");
        check(jwk.k === originalJwk.k, label + " JWK material");
        check(jwk.alg === target.jwkAlg, label + " JWK alg");
        check(jwk.ext === true, label + " JWK ext");
        check(equalUsages(jwk.key_ops, target.usages), label + " JWK key_ops");

        await checkFunctional(original, restored, target, label);

        const restricted = await subtle.unwrapKey(
            format, wrapped, wrappingKey, algorithm,
            target.algorithm, false, target.restrictedUsages
        );

        checkKey(restricted, target, false, target.restrictedUsages,
            label + " restricted");

        await checkFunctional(original, restricted, target, label + " restricted");

        await rejects(
            function () {
                return subtle.exportKey("raw", restricted);
            },
            accessError,
            label + " nonextractable raw export"
        );

        await rejects(
            function () {
                return subtle.wrapKey(format, restricted, wrappingKey,
                    wrapAlgorithm(mode));
            },
            accessError,
            label + " nonextractable wrap"
        );

        await rejects(
            function () {
                return subtle.unwrapKey(
                    format, wrapped, wrappingKey, algorithm,
                    target.algorithm, true, [target.invalidUsage]
                );
            },
            "SyntaxError",
            label + " invalid target usage"
        );

        await rejects(
            function () {
                return subtle.unwrapKey(
                    format, wrapped, wrappingKey, algorithm,
                    target.algorithm, true, []
                );
            },
            "SyntaxError",
            label + " empty target usages"
        );

        if (target.name === "HMAC") {
            await rejects(
                function () {
                    return subtle.sign("HMAC", restricted, bytes(8, 3));
                },
                "InvalidAccessError",
                label + " verify-only key cannot sign"
            );
        } else {
            await rejects(
                function () {
                    return subtle.encrypt(wrapAlgorithm("AES-GCM"),
                        restricted, bytes(8, 3));
                },
                "InvalidAccessError",
                label + " decrypt-only key cannot encrypt"
            );
        }

        if (mode === "AES-GCM") {
            const damaged = new Uint8Array(wrapped.slice(0));
            damaged[damaged.length - 1] ^= 1;

            await rejects(
                function () {
                    return subtle.unwrapKey(
                        format, damaged, wrappingKey, algorithm,
                        target.algorithm, true, target.usages
                    );
                },
                "OperationError",
                label + " corrupted authentication tag"
            );

            const wrongAad = Object.assign({}, algorithm, {
                additionalData: bytes(13, 118)
            });

            await rejects(
                function () {
                    return subtle.unwrapKey(
                        format, wrapped, wrappingKey, wrongAad,
                        target.algorithm, true, target.usages
                    );
                },
                "OperationError",
                label + " incorrect additional data"
            );
        }

        if (mode === "AES-CBC") {
            await rejects(
                function () {
                    return subtle.unwrapKey(
                        format, wrapped.slice(0, wrapped.byteLength - 1),
                        wrappingKey, algorithm, target.algorithm, true, target.usages
                    );
                },
                "OperationError",
                label + " truncated CBC ciphertext"
            );
        }
    }

    async function testPermissions(mode, material, target, original) {
        const wrapOnly = await subtle.importKey(
            "raw", material, mode, false, ["wrapKey"]
        );
        const unwrapOnly = await subtle.importKey(
            "raw", material, mode, false, ["unwrapKey"]
        );
        const encryptOnly = await subtle.importKey(
            "raw", material, mode, false, ["encrypt"]
        );
        const decryptOnly = await subtle.importKey(
            "raw", material, mode, false, ["decrypt"]
        );

        const otherMode = mode === "AES-CBC" ? "AES-CTR" : "AES-CBC";
        const wrongKey = await subtle.importKey(
            "raw", material, otherMode, false, ["wrapKey", "unwrapKey"]
        );

        for (const format of formats) {
            const label = mode + " " + format + " " + target.name + " permissions";
            const algorithm = wrapAlgorithm(mode);
            const wrapped = await subtle.wrapKey(format, original, wrapOnly, algorithm);

            const restored = await subtle.unwrapKey(
                format, wrapped, unwrapOnly, algorithm,
                target.algorithm, true, target.usages
            );

            check(equalBytes(await subtle.exportKey("raw", restored), target.material),
                label + " separate wrap and unwrap keys");

            for (const entry of [
                [unwrapOnly, "unwrap-only"],
                [encryptOnly, "encrypt-only"],
                [wrongKey, "wrong algorithm"]
            ]) {
                await rejects(
                    function () {
                        return subtle.wrapKey(format, original, entry[0],
                            wrapAlgorithm(mode));
                    },
                    "InvalidAccessError",
                    label + " wrap with " + entry[1]
                );
            }

            for (const entry of [
                [wrapOnly, "wrap-only"],
                [decryptOnly, "decrypt-only"],
                [wrongKey, "wrong algorithm"]
            ]) {
                await rejects(
                    function () {
                        return subtle.unwrapKey(
                            format, wrapped, entry[0], algorithm,
                            target.algorithm, true, target.usages
                        );
                    },
                    "InvalidAccessError",
                    label + " unwrap with " + entry[1]
                );
            }
        }
    }

    async function testMalformedJwk(mode, encryptionKey, wrappingKey, target, original) {
        const label = mode + " jwk " + target.name;
        const valid = await subtle.exportKey("jwk", original);
        const encoder = new TextEncoder();

        async function unwrapText(text, extractable, usages) {
            const algorithm = wrapAlgorithm(mode);
            const ciphertext = await subtle.encrypt(
                algorithm, encryptionKey, encoder.encode(text)
            );
            return subtle.unwrapKey(
                "jwk", ciphertext, wrappingKey, algorithm,
                target.algorithm, extractable, usages
            );
        }

        async function rejectText(text, description) {
            await rejects(
                function () {
                    return unwrapText(text, true, target.usages);
                },
                "DataError",
                label + " " + description
            );
        }

        const control = await unwrapText(JSON.stringify(valid), true, target.usages);
        check(equalBytes(await subtle.exportKey("raw", control), target.material),
            label + " independently encrypted valid JWK");

        await rejectText("{", "invalid JSON");
        await rejectText("", "empty JSON");
        await rejectText("{}", "missing key fields");

        const missingK = Object.assign({}, valid);
        delete missingK.k;
        await rejectText(JSON.stringify(missingK), "missing k");

        const missingKty = Object.assign({}, valid);
        delete missingKty.kty;
        await rejectText(JSON.stringify(missingKty), "missing kty");

        const malformed = [
            [{ kty: "RSA" }, "incorrect kty"],
            [{ alg: target.name === "HMAC" ? "HS512" : "A256GCM" },
                "incompatible alg"],
            [{ ext: false }, "extractability conflict"],
            [{ key_ops: [] }, "empty key_ops conflict"],
            [{ key_ops: target.restrictedUsages }, "key_ops missing requested usage"],
            [{ key_ops: [target.usages[0], target.usages[0], target.usages[1]] },
                "duplicate key_ops"],
            [{ use: target.name === "HMAC" ? "enc" : "sig" },
                "incompatible use"]
        ];

        for (const entry of malformed) {
            await rejectText(JSON.stringify(Object.assign({}, valid, entry[0])),
                entry[1]);
        }

        if (target.name === "AES-GCM") {
            await rejectText(JSON.stringify(Object.assign({}, valid, {
                k: "AQID"
            })), "invalid AES key length");
        }

        const nonextractable = Object.assign({}, valid, { ext: false });
        const restricted = await unwrapText(
            JSON.stringify(nonextractable), false, target.restrictedUsages
        );

        checkKey(restricted, target, false, target.restrictedUsages,
            label + " compatible ext false");

        await checkFunctional(original, restricted, target,
            label + " compatible ext false");
    }

    for (const mode of modes) {
        await run(mode + " setup", async function () {
            const material = bytes(32, 149 + modes.indexOf(mode));
            const wrappingKey = await subtle.importKey(
                "raw", material, mode, false, ["wrapKey", "unwrapKey"]
            );
            const encryptionKey = await subtle.importKey(
                "raw", material, mode, false, ["encrypt"]
            );

            check(wrappingKey.extractable === false,
                mode + " nonextractable wrapping key");
            check(equalUsages(wrappingKey.usages, ["wrapKey", "unwrapKey"]),
                mode + " wrapping key usages");

            for (const target of targets) {
                await run(mode + " " + target.name + " setup", async function () {
                    const original = await subtle.importKey(
                        "raw", target.material, target.algorithm, true, target.usages
                    );

                    for (const format of formats) {
                        await run(mode + " " + format + " " + target.name,
                            async function () {
                                await testRoundTrip(
                                    mode, format, wrappingKey, target, original
                                );
                            });
                    }

                    await run(mode + " " + target.name + " permissions",
                        async function () {
                            await testPermissions(mode, material, target, original);
                        });

                    await run(mode + " " + target.name + " malformed JWK",
                        async function () {
                            await testMalformedJwk(
                                mode, encryptionKey, wrappingKey, target, original
                            );
                        });
                });
            }
        });
    }

    if (failures === 0) {
        console.log("wrap-modes done: " + checks + " checks, 0 failed");
    } else {
        console.log("WRAP-MODES FAIL " + failures + " of " + checks + " checks failed");
    }
})().catch(function (error) {
    console.log("WRAP-MODES FAIL unexpected error: " + String(error));
});
