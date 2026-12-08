using System.Security.Cryptography;
using System.Text;
using Zaehlwerk.Internal;

namespace Zaehlwerk;

/// <summary>The compliance description and the annex rendered from it.</summary>
public static class Compliance
{
    /// <summary>
    /// Describes what this configuration records, keeps, shows and refuses.
    /// Validates like start-up does and throws <see cref="ZaehlwerkConfigException"/>
    /// for a configuration it would refuse. Opens nothing and calls no callback.
    /// </summary>
    public static ComplianceDescription DescribeConfiguration(ZaehlwerkOptions options)
    {
        var c = ConfigResolver.Resolve(options);
        var p = c.Profile;
        var country = p.Country.Allowed && c.Country;
        var referrer = p.ReferrerHost;

        CollectorRoutes routes;
        if (c.Collector is null)
        {
            routes = new CollectorRoutes(CollectorRoutesKind.Off, []);
        }
        else if (c.Collector.RoutesRule is not null)
        {
            routes = new CollectorRoutes(CollectorRoutesKind.HostRule, []);
        }
        else if (c.Collector.Routes is { } list)
        {
            routes = new CollectorRoutes(CollectorRoutesKind.List, Js.SortedUnique(list));
        }
        else
        {
            routes = new CollectorRoutes(CollectorRoutesKind.Any, []);
        }

        var props = new SortedDictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);
        var propNames = new List<string>();
        foreach (var (name, keys) in c.Props)
        {
            props[name] = Js.SortedUnique(keys);
            propNames.Add(name);
        }

        var never = new List<string>
        {
            "full_urls", "query_strings", "ip_addresses", "user_agents", "visitor_user_ids", "cookies_or_device_storage",
        };
        if (!referrer)
        {
            never.Add("referrer_host");
        }
        never.Add("utm_source");
        if (!country)
        {
            never.Add("country");
        }

        var unsigned = new ComplianceDescription(
            c.App,
            new ProfileDescription(c.ProfileId, p.For, c.Custom, c.Extends),
            new PageViewsDescription(
                c.Views,
                Js.SortedUnique(c.Exclude),
                new CollectorDescription(
                    c.Collector is not null,
                    routes,
                    p.CollectorRoutesRequired,
                    c.Collector?.Origins is { } origins ? Js.SortedUnique(origins) : [])),
            new FieldsDescription(p.TimeResolution, referrer, country),
            new VisitorDescription(
                [.. p.Visitor.Identity.Where(s => s != IdentitySource.UserId || c.Identify)],
                p.Visitor.HashKept),
            new EventsDescription(
                Js.SortedUnique([.. c.Events, .. propNames]),
                props,
                c.EventsWithoutPerson),
            new RetentionDescription(
                p.RawRetention.IsDayClose
                    ? RawRetention.DayClose
                    : RawRetention.ForDays(c.Retention.RawDays ?? p.RawRetention.Days),
                p.RollupHour.Enabled ? c.Retention.RollupHourMonths ?? p.RollupHour.RetentionMonths : null,
                p.RollupDay.Enabled ? c.Retention.RollupDayMonths ?? p.RollupDay.RetentionMonths : null,
                c.Jobs),
            new AnswersDescription(
                p.TimeResolution,
                c.K,
                p.K.Default,
                p.K.Min,
                p.SuppressedRows,
                p.PerPersonViews,
                c.MaxPeriodDays),
            new AccessDescription(c.AccessLog, p.AccessLog.Required, c.AccessLog && p.AccessLog.Exportable),
            never,
            c.HostClock,
            SdkInfo.Version,
            string.Empty);
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(Js.CanonicalJson(unsigned.Body())));
        return unsigned with { Fingerprint = "sha256:" + Convert.ToHexStringLower(digest) };
    }

    /// <summary>
    /// Renders a description as Markdown with fixed headings, for use as or in
    /// an annex to a works agreement. The operator fills in the purpose.
    /// </summary>
    public static string RenderCompliance(ComplianceDescription description, Locale locale)
    {
        ArgumentNullException.ThrowIfNull(description);
        return ComplianceRenderer.Render(description, locale);
    }
}
