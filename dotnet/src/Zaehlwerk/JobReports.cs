namespace Zaehlwerk;

/// <summary>What the hourly rollup did in one run.</summary>
/// <param name="Skipped">True when the profile keeps no hourly rollups; nothing was done.</param>
/// <param name="Hours">Hours for which rollup rows were written.</param>
/// <param name="From">First hour bucket (ms) the watermark moved over, or null.</param>
/// <param name="To">Last hour bucket (ms) the watermark moved over, or null.</param>
public sealed record RollupReport(bool Skipped, int Hours, long? From, long? To);

/// <summary>What day close did in one run.</summary>
/// <param name="Days">Days closed by this run that had events.</param>
/// <param name="From">The first such day (<c>YYYY-MM-DD</c>), or null.</param>
/// <param name="To">The last such day, or null.</param>
public sealed record DayCloseReport(int Days, string? From, string? To);

/// <summary>What retention deleted in one run.</summary>
/// <param name="RollupHour">Hourly rollup rows deleted.</param>
/// <param name="RollupDay">Daily rollup rows deleted.</param>
/// <param name="Events">Raw events deleted.</param>
public sealed record RetentionReport(int RollupHour, int RollupDay, int Events);

/// <summary>A job's result: it ran, or another process held its lease and it did not.</summary>
/// <typeparam name="T">The job's report.</typeparam>
/// <param name="Ran">Whether this call ran the job.</param>
/// <param name="Report">What the job did; null when it did not run.</param>
public sealed record JobResult<T>(bool Ran, T? Report = default)
    where T : class;

/// <summary>The result of <see cref="ZaehlwerkService.RunJobsAsync"/>.</summary>
/// <param name="Rollup">The hourly rollup.</param>
/// <param name="DayClose">Day close.</param>
/// <param name="Retention">Retention.</param>
public sealed record RunReport(JobResult<RollupReport> Rollup, JobResult<DayCloseReport> DayClose, JobResult<RetentionReport> Retention);

/// <summary>When day close last ran and whether it is overdue.</summary>
/// <param name="LastDayClose">The last closed day (<c>YYYY-MM-DD</c>), or null if none.</param>
/// <param name="DayCloseOverdue">Whether a UTC day ended more than two hours ago and is not closed.</param>
public sealed record JobStatus(string? LastDayClose, bool DayCloseOverdue);
