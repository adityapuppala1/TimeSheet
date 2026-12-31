-- The timesheet.rejected email told people to fix and resubmit the entry. A rejected entry stays as a record of the decision and
-- cannot be edited or sent again: the hours are logged again as a new entry. The button now opens the entry itself.
--
-- ONLY the untouched default is replaced: the row is updated when its body still hashes to the body prisma/email-templates-seed.ts
-- had from the first version until this one. A template an admin has edited is left exactly as it is. The variables list follows
-- the body. No structure and no grant changes, and a second run matches nothing.
UPDATE `EmailTemplate`
SET
  `bodyHtml` = '<!doctype html>
<html lang="en" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TimeSphere</title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<![endif]-->
<style>
  @media only screen and (max-width:620px) {
    .ts-container { width:100% !important; max-width:100% !important; }
    .ts-px { padding-left:20px !important; padding-right:20px !important; }
    .ts-stack { display:block !important; width:100% !important; }
    .ts-h1 { font-size:22px !important; line-height:30px !important; }
    .ts-btn a { padding:14px 22px !important; font-size:14px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:#F7F9FB;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;color:#0F172A;">
<div style="display:none;font-size:1px;color:#F7F9FB;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">Reviewer: {{reviewer}}. Reason inside.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F7F9FB" style="background-color:#F7F9FB;">
  <tr>
    <td align="center" style="padding:32px 12px;">
      <table role="presentation" class="ts-container" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background-color:#FFFFFF;border-radius:12px;border:1px solid #E2E8F0;overflow:hidden;">
        <tr>
          <td bgcolor="#DC2626" style="padding:20px 28px;background-color:#DC2626;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="font-family:''Segoe UI'',Arial,Helvetica,sans-serif;font-size:18px;font-weight:800;color:#FFFFFF;letter-spacing:0.4px;">
                  TimeSphere
                </td>
                <td align="right" style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:rgba(255,255,255,0.85);text-transform:uppercase;letter-spacing:1px;font-weight:600;">
                  Enterprise Time Tracking
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td class="ts-px" style="padding:28px;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;color:#0F172A;font-size:14px;line-height:22px;">
            <h1 class="ts-h1" style="margin:0 0 14px;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;font-size:24px;line-height:32px;letter-spacing:-0.2px;font-weight:800;color:#0F172A;">Action required — entry rejected</h1>
            <p style="margin:0 0 12px;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;font-size:15px;line-height:23px;color:#0F172A;">Hi {{name}}, your entry for <strong>{{date}}</strong> on <strong>{{project}}</strong> was rejected by <strong>{{reviewer}}</strong>.</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;border-left:4px solid #DC2626;background-color:#FFF5F5;border-radius:0 8px 8px 0;">
              <tr>
                <td style="padding:14px 16px;">
                  <p style="margin:0 0 6px;font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;color:#DC2626;text-transform:uppercase;letter-spacing:0.7px;">Reason</p>
                  <p style="margin:0;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;font-size:14px;line-height:21px;color:#0F172A;">{{reason}}</p>
                </td>
              </tr>
            </table>
            <p style="margin:0 0 12px;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#0F172A;">The entry stays as a record of the decision and cannot be changed. Log the hours again with the fix: the new entry goes to your reviewer.</p>
            <table role="presentation" class="ts-btn" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 8px;">
              <tr>
                <td align="center">
                  <!--[if mso]>
                  <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="{{appUrl}}/app/history?entry={{entryId}}" style="height:46px;v-text-anchor:middle;width:240px;" arcsize="14%" strokecolor="#DC2626" fillcolor="#DC2626">
                    <w:anchorlock/>
                    <center style="color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;">See the entry</center>
                  </v:roundrect>
                  <![endif]-->
                  <!--[if !mso]><!-->
                  <a href="{{appUrl}}/app/history?entry={{entryId}}" target="_blank" style="display:inline-block;background-color:#DC2626;color:#ffffff;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;line-height:1;text-decoration:none;padding:14px 28px;border-radius:8px;border:1px solid #DC2626;">See the entry</a>
                  <!--<![endif]-->
                </td>
              </tr>
            </table>
            <p style="margin:0 0 12px;font-family:''Segoe UI'',Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;color:#64748B;">If you think this rejection was a mistake, reply to this email or contact {{reviewer}} directly.</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;border-top:1px solid #E2E8F0;">
              <tr>
                <td style="padding-top:16px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#64748B;">
                  You''re receiving this because of activity on your TimeSphere workspace. Manage notification preferences inside the app.
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
      <table role="presentation" class="ts-container" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">
        <tr>
          <td align="center" style="padding:14px;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#94A3B8;">
            © TimeSphere &middot; This is an automated message
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>',
  `variables` = JSON_ARRAY('name', 'date', 'project', 'reviewer', 'reason', 'entryId', 'appUrl'),
  `updatedAt` = NOW(3)
WHERE `key` = 'timesheet.rejected'
  AND SHA2(`bodyHtml`, 256) = 'a79d1d74c5fa79d3361101b29e6f1e915e183db6fb7a0ce4be9a1a0fb53bc96e';
