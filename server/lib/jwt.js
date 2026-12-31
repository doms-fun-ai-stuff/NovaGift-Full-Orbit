import jwt from "jsonwebtoken";

function getJwtSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('FATAL: JWT_SECRET environment variable is required.');
    return secret;
}

export function signClaimToken(payload) {
    return jwt.sign(payload, getJwtSecret(), {
        expiresIn: "7d"
    });
}

export function verifyClaimToken(token) {
    const decoded = jwt.verify(token, getJwtSecret());
    return decoded;
}

export default {
    signClaimToken,
    verifyClaimToken
};
