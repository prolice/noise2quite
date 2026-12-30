using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>Deletes an account with all that belongs to it, whether its owner or an administrator asks.</summary>
public sealed class AccountRemoval(
    UserManager<AppUser> users, AppDbContext db, PointsDataService points, SessionCheck sessions, SignInThrottle throttle)
{
    /// <remarks>
    /// Profile, points, preferences, receipts of charts, linked logins and sessions go with the account, by the
    /// foreign keys. The privacy page of the site says so: what is added for an account must go here too.
    /// </remarks>
    public async Task<IdentityResult> RemoveAsync(AppUser user)
    {
        var result = await users.DeleteAsync(user);
        if (!result.Succeeded) return result;

        await db.ExternalAuthCodes.Where(c => c.UserId == user.Id).ExecuteDeleteAsync();   // no foreign key
        sessions.Forget(user.Id);
        throttle.Forget(user.Id);
        points.Reload();
        return result;
    }
}
