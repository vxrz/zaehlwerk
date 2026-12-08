using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

namespace Zaehlwerk.AspNetCore;

/// <summary>Wiring for <c>Program.cs</c>.</summary>
public static class ZaehlwerkExtensions
{
    /// <summary>
    /// Registers one <see cref="ZaehlwerkService"/> for the application. It is created when first
    /// needed (by <see cref="UseZaehlwerk(IApplicationBuilder)"/>, so a wrong setting stops start-up)
    /// and disposed with the host.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <param name="options">Builds the options; it may use other services, such as a connection.</param>
    public static IServiceCollection AddZaehlwerk(this IServiceCollection services, Func<IServiceProvider, ZaehlwerkOptions> options)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(options);
        return services.AddSingleton(sp => ZaehlwerkService.Create(options(sp)));
    }

    /// <summary>Registers one <see cref="ZaehlwerkService"/> for the application, created from <paramref name="options"/>.</summary>
    public static IServiceCollection AddZaehlwerk(this IServiceCollection services, ZaehlwerkOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return services.AddZaehlwerk(_ => options);
    }

    /// <summary>
    /// Adds the middleware for a service you created yourself. It serves <see cref="ZaehlwerkService.BasePath"/>
    /// and records the other requests; the route template is read once the rest of the pipeline has
    /// answered, so it works before or after <c>UseRouting</c>. Add it after what must run first, such as
    /// forwarded-headers handling, and before the host's endpoints. The caller disposes the service.
    /// </summary>
    public static IApplicationBuilder UseZaehlwerk(this IApplicationBuilder app, ZaehlwerkService zw)
    {
        ArgumentNullException.ThrowIfNull(app);
        return app.UseMiddleware<ZaehlwerkMiddleware>(zw);
    }

    /// <summary>Adds the middleware for the service registered with <c>AddZaehlwerk</c>.</summary>
    public static IApplicationBuilder UseZaehlwerk(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        return app.UseZaehlwerk(app.ApplicationServices.GetRequiredService<ZaehlwerkService>());
    }
}
