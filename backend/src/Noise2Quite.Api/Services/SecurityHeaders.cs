namespace Noise2Quite.Api.Services;

/// <summary>What browsers may do with the answers of the API: data and images, never a page.</summary>
public static class SecurityHeaders
{
    public static void UseSecurityHeaders(this WebApplication app)
    {
        var development = app.Environment.IsDevelopment();
        app.Use((context, next) =>
        {
            // When the answer starts: the handler of the exceptions clears what was set before.
            context.Response.OnStarting(() =>
            {
                var headers = context.Response.Headers;
                headers.XContentTypeOptions = "nosniff";
                headers.XFrameOptions       = "DENY";
                headers["Referrer-Policy"]  = "no-referrer";
                // The Swagger page, in development only, has scripts of its own.
                if (!development || !context.Request.Path.StartsWithSegments("/swagger"))
                    headers.ContentSecurityPolicy = "default-src 'none'; frame-ancestors 'none'";
                // Not UseHsts: it asks for a request seen as HTTPS, which the proxy of the host hides.
                if (!development) headers.StrictTransportSecurity = "max-age=31536000";
                return Task.CompletedTask;
            });
            return next(context);
        });
    }
}
