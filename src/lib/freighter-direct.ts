/**
 * Direct Freighter API wrapper for diagnostic and testing purposes
 */
import * as Freighter from '@stellar/freighter-api';

export async function isConnected() {
  try {
    const result = await Freighter.isConnected();
    return result;
  } catch (error) {
    return { isConnected: false, error: String(error) };
  }
}

export async function requestAccess() {
  try {
    const result = await Freighter.requestAccess();
    return result;
  } catch (error) {
    return { error: String(error) };
  }
}

export async function getAddress() {
  try {
    const result = await Freighter.getAddress();
    return result;
  } catch (error) {
    return { error: String(error), address: null };
  }
}

export async function getNetworkDetails() {
  try {
    const result = await Freighter.getNetworkDetails();
    return result;
  } catch (error) {
    return { error: String(error), networkPassphrase: null };
  }
}

export async function signTransaction(
  xdr: string,
  options?: { networkPassphrase?: string; accountToSign?: string }
) {
  try {
    const result = await Freighter.signTransaction(xdr, options);
    return result;
  } catch (error) {
    return { error: String(error), signedTxXdr: null };
  }
}
