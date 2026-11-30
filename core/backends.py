import re
from django.contrib.auth import get_user_model
from django.contrib.auth.backends import ModelBackend

class RutOCorreoBackend(ModelBackend):
    def authenticate(self, request, username=None, password=None, **kwargs):
        Usuario = get_user_model()
        if not username or not password:
            return None
        username = username.strip()
        user = None

        if "@" in username:
            user = Usuario.objects.filter(correo__iexact=username).first()
        else:
            limpio = re.sub(r"[^0-9kK]", "", username).upper()
            if len(limpio) >= 2 and limpio[:-1].isdigit():
                user = Usuario.objects.filter(
                    rut=int(limpio[:-1]), dv_rut__iexact=limpio[-1]
                ).first()

        if user and user.check_password(password) and self.user_can_authenticate(user):
            return user
        return None
