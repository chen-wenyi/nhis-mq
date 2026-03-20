// import { Resend } from 'resend';

export async function sendMailOnSucceed(content: string) {
  // const resend = new Resend(process.env.RESEND_API_KEY);
  // const { data, error } = await resend.emails.send({
  //   from: 'NHIS <onboarding@resend.dev>',
  //   to: ['chwwyi@gmail.com'],
  //   subject: '✅ NHIS AI Summary Generation Succeeded',
  //   html: `<pre style="font-family: monospace, sans-serif; white-space: pre-wrap; word-wrap: break-word;">${content}</pre>`,
  // });
  // if (error) {
  //   console.error({ error });
  // }
  // console.log({ data });
}

export async function sendMailOnFail(errorMessage: string) {
  // const resend = new Resend(process.env.RESEND_API_KEY);
  // const { data, error } = await resend.emails.send({
  //   from: 'NHIS <onboarding@resend.dev>',
  //   to: ['chwwyi@gmail.com'],
  //   subject: '❌ NHIS AI Summary Generation Failed',
  //   html: `<pre style="font-family: monospace, sans-serif; white-space: pre-wrap; word-wrap: break-word;">${errorMessage}</pre>`,
  // });
  // if (error) {
  //   console.error({ error });
  // }
  // console.log({ data });
}
