// Test-only injected read failure; never included in the shipped package.
public sealed class SecretStream : System.IO.MemoryStream
{
    public override int Read(byte[] buffer, int offset, int count)
    {
        throw new System.Exception("SECRET /private/path command credentials");
    }
}
