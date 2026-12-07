using System.Text;
using NSec.Cryptography;

namespace StabilityMatrix.Core.Updater;

public class SignatureChecker
{
    private static readonly SignatureAlgorithm Algorithm = SignatureAlgorithm.Ed25519;
    // Mobile companion fork: updates are signed by the fork's own release workflow
    // (.github/workflows/fork-release.yml, secret UPDATE_SIGNING_KEY), not by LykosAI.
    // The workflow replaces the key line below with the public half of that secret, so only
    // release builds accept the fork's manifest; local builds keep this placeholder key.
    private const string UpdatePublicKey =
        "-----BEGIN PUBLIC KEY-----\n"
        + "MCowBQYDK2VwAyEAvH3B0ckTE8Cqi89RqqPhaL+g35rHRQTQ857HF8c+VEE=\n"
        + "-----END PUBLIC KEY-----\n";

    private readonly PublicKey publicKey;

    /// <summary>
    /// Initializes a new instance of SignatureChecker.
    /// </summary>
    /// <param name="publicKeyPkix">Pkix format public key. Defaults to update verification key.</param>
    public SignatureChecker(string? publicKeyPkix = null)
    {
        publicKey = PublicKey.Import(
            Algorithm,
            Encoding.ASCII.GetBytes(publicKeyPkix ?? UpdatePublicKey),
            KeyBlobFormat.PkixPublicKeyText
        );
    }

    /// <summary>
    /// Verifies the signature of provided data.
    /// </summary>
    /// <param name="data">Data to verify</param>
    /// <param name="signature">Signature in base64 encoding</param>
    /// <returns>True if verified</returns>
    public bool Verify(string data, string signature)
    {
        var signatureBytes = Convert.FromBase64String(signature);
        return Algorithm.Verify(publicKey, Encoding.UTF8.GetBytes(data), signatureBytes);
    }

    /// <summary>
    /// Verifies the signature of provided data.
    /// </summary>
    /// <param name="data">Data to verify</param>
    /// <param name="signature">Signature in base64 encoding</param>
    /// <returns>True if verified</returns>
    public bool Verify(ReadOnlySpan<byte> data, ReadOnlySpan<byte> signature)
    {
        return Algorithm.Verify(publicKey, data, signature);
    }
}
