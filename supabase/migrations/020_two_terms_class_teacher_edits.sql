-- The school year has two terms. Term 2 now runs to the end of the year and the
-- old Term 3 goes (it had no timetable). Health records keep two terms a year.
update terms t set ends_on = t3.ends_on
from terms t3
where t.year_id = t3.year_id and t.position = 2 and t3.position = 3;
delete from terms where position > 2;
alter table terms add constraint terms_two_per_year check (position between 1 and 2);

delete from health_records where term_no > 2;
alter table health_records drop constraint health_records_term_no_check;
alter table health_records add constraint health_records_term_no_check check (term_no between 1 and 2);

-- A grade's class teacher can edit their students' personal details and family
-- contacts, and upload their missing documents. Admins can still edit everything.
-- (Policies apply to anon too, for the demo mode without sign-in; see 018.)
create policy "class teacher update" on students for update to authenticated, anon
  using ((select private.is_class_teacher(grade_id))) with check ((select private.is_class_teacher(grade_id)));

create function private.teaches_homeroom_of(sid int) returns boolean
language sql stable security definer set search_path = public, private as $$
  select exists (select 1 from students s where s.id = sid and private.is_class_teacher(s.grade_id))
$$;
grant execute on function private.teaches_homeroom_of(int) to authenticated, anon;

create policy "class teacher insert" on guardians for insert to authenticated, anon with check ((select private.teaches_homeroom_of(student_id)));
create policy "class teacher update" on guardians for update to authenticated, anon
  using ((select private.teaches_homeroom_of(student_id))) with check ((select private.teaches_homeroom_of(student_id)));
create policy "class teacher delete" on guardians for delete to authenticated, anon using ((select private.teaches_homeroom_of(student_id)));

create policy "class teacher update" on student_documents for update to authenticated, anon
  using ((select private.teaches_homeroom_of(student_id))) with check ((select private.teaches_homeroom_of(student_id)));

-- Document files live at documents/students/<student id>/...
create function private.document_student(path text) returns int
language sql immutable set search_path = public, private as $$
  select case when split_part(path, '/', 1) = 'students' and split_part(path, '/', 2) ~ '^[0-9]+$' then split_part(path, '/', 2)::int end
$$;
grant execute on function private.document_student(text) to authenticated, anon;

create policy "class teacher read documents" on storage.objects for select to authenticated, anon
  using (bucket_id = 'documents' and private.teaches_homeroom_of(private.document_student(name)));
create policy "class teacher upload documents" on storage.objects for insert to authenticated, anon
  with check (bucket_id = 'documents' and private.teaches_homeroom_of(private.document_student(name)));
